import './style.css';
import Chart from 'chart.js/auto';
import { GEMINI_SYSTEM_PROMPT } from './utils/systemPrompt.js';
import { db, auth } from './firebase-config.js';
import { signInAnonymously, onAuthStateChanged } from 'firebase/auth';
import { collection, addDoc, serverTimestamp, query, where, orderBy, onSnapshot } from 'firebase/firestore';

// --- DOM ELEMENTS ---
const inputView = document.getElementById('inputView');
const resultsView = document.getElementById('resultsView');
const resetBtn = document.getElementById('resetBtn');
const videoStream = document.getElementById('cameraStream');
const cameraPlaceholder = document.getElementById('cameraPlaceholder');
const captureBtn = document.getElementById('captureBtn');
const fileUpload = document.getElementById('fileUpload');
const snapshotCanvas = document.getElementById('snapshotCanvas');
const aiLoader = document.getElementById('aiLoader');
const macroChartCanvas = document.getElementById('macroChart');
const resultFoodName = document.getElementById('resultFoodName');
const resultWeight = document.getElementById('resultWeight');
const resultCalories = document.getElementById('resultCalories');
const resultProtein = document.getElementById('resultProtein');
const resultFats = document.getElementById('resultFats');
const resultCarbs = document.getElementById('resultCarbs');
const resultSummary = document.getElementById('resultSummary');

// --- APP STATE ---
let activeMediaStream = null;
let chartInstance = null;
let currentUserUid = null;
let historyUnsubscribe = null;

// --- INITIALIZATION ---
async function initCamera() {
  try {
    const constraints = { video: { facingMode: { ideal: 'environment' } } };
    activeMediaStream = await navigator.mediaDevices.getUserMedia(constraints);
    videoStream.srcObject = activeMediaStream;
    videoStream.onplaying = () => {
      cameraPlaceholder.classList.add('hidden');
      videoStream.classList.remove('hidden');
    };
  } catch (error) {
    cameraPlaceholder.innerHTML = `<span class="text-sm font-medium text-red-400">Kamera tidak tersedia. Silakan upload foto.</span>`;
  }
}

function initializeAuth() {
  captureBtn.disabled = true;
  onAuthStateChanged(auth, (user) => {
    if (user) {
      currentUserUid = user.uid;
      captureBtn.disabled = false;
      captureBtn.classList.remove('opacity-50', 'cursor-not-allowed', 'saturate-0');
      listenToHistoryUpdates();
      // console.log("NutriLens Security: Active. UID:", currentUserUid);
    } else {
      signInAnonymously(auth).catch((e) => console.error("Auth Error:", e));
    }
  });
}

// --- CORE UTILITIES ---
function extractAndCompressFrame() {
  const context = snapshotCanvas.getContext('2d');
  snapshotCanvas.width = videoStream.videoWidth || 1080;
  snapshotCanvas.height = videoStream.videoHeight || 1080;
  context.drawImage(videoStream, 0, 0, snapshotCanvas.width, snapshotCanvas.height);
  return snapshotCanvas.toDataURL('image/jpeg', 0.7);
}

function toggleAiProcessingState(isProcessing) {
  if (isProcessing) {
    captureBtn.disabled = true;
    aiLoader.classList.remove('hidden', 'opacity-0');
  } else {
    captureBtn.disabled = false;
    aiLoader.classList.add('hidden', 'opacity-0');
  }
}

// --- AI VISION LOGIC (THE BRAIN) ---
async function analyzeFood(compressedBase64) {
  const API_KEY = import.meta.env.VITE_GEMINI_API_KEY;

  if (!API_KEY) {
    alert("Kabel API Putus! Tambahkan VITE_GEMINI_API_KEY di file .env");
    return;
  }

  toggleAiProcessingState(true);

  try {
    const rawBase64 = compressedBase64.split(',')[1];

    // FETCH LANGKAH KE GOOGLE GEMINI
    const response = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${API_KEY}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        systemInstruction: {
          parts: [{ text: GEMINI_SYSTEM_PROMPT }]
        },
        contents: [{
          parts: [
            { inlineData: { mimeType: "image/jpeg", data: rawBase64 } },
            { text: "Analyze this image and provide nutrition data in strict JSON." }
          ]
        }],
        generationConfig: {
          responseMimeType: "application/json",
          temperature: 0.1
        }
      })
    });

    const result = await response.json();

    if (!result.candidates || !result.candidates[0]) throw new Error("AI Gagal merespon.");

    const nutriData = JSON.parse(result.candidates[0].content.parts[0].text);

    // SATPAM: Validasi isFood
    if (nutriData.isFood === false) {
      alert("⚠️ Deteksi Gagal: " + (nutriData.warning || "Bukan makanan."));
      toggleAiProcessingState(false);
      return;
    }

    // Jika Lolos: Simpan & Tampilkan
    saveScanToHistory(nutriData);
    renderDashboard(nutriData);

  } catch (error) {
    console.error("Vision Error:", error);
    alert("Gagal menganalisis gambar. Pastikan koneksi internet stabil.");
  } finally {
    toggleAiProcessingState(false);
  }
}

// --- UI & DATA RENDERING ---
function renderDashboard(data) {
  resultFoodName.textContent = data.foodName;
  resultWeight.textContent = `Porsi Estimasi: ${data.estimatedWeightGrams}g`;
  resultCalories.textContent = data.totalCalories;
  resultProtein.textContent = `${data.macros.protein}g`;
  resultFats.textContent = `${data.macros.fats}g`;
  resultCarbs.textContent = `${data.macros.carbs}g`;

  // Render Chart.js
  if (chartInstance) chartInstance.destroy();
  const ctx = macroChartCanvas.getContext('2d');
  chartInstance = new Chart(ctx, {
    type: 'doughnut',
    data: {
      labels: ['Protein', 'Fats', 'Carbs'],
      datasets: [{
        data: [data.macros.protein, data.macros.fats, data.macros.carbs],
        backgroundColor: ['#3b82f6', '#f59e0b', '#10b981'],
        borderWidth: 0
      }]
    },
    options: {
      maintainAspectRatio: true,
      cutout: '80%',
      plugins: { legend: { display: false } }
    }
  });

  inputView.classList.add('hidden');
  resultsView.classList.remove('hidden');
}

// --- FIRESTORE OPERATIONS ---
async function saveScanToHistory(data) {
  if (!currentUserUid) return;
  try {
    await addDoc(collection(db, 'scans'), {
      ownerId: currentUserUid,
      foodName: data.foodName,
      totalCalories: data.totalCalories,
      macros: data.macros,
      timestamp: serverTimestamp()
    });
  } catch (e) {
    console.error("Gagal simpan ke Cloud:", e);
  }
}

function listenToHistoryUpdates() {
  if (!currentUserUid) return;
  if (historyUnsubscribe) historyUnsubscribe();

  const startOfToday = new Date();
  startOfToday.setHours(0, 0, 0, 0);

  const secureQuery = query(
    collection(db, 'scans'),
    where('ownerId', '==', currentUserUid),
    where('timestamp', '>=', startOfToday),
    orderBy('timestamp', 'desc')
  );

  historyUnsubscribe = onSnapshot(secureQuery, (snapshot) => {
    let sumCalories = 0;
    const itemsHtml = [];

    snapshot.forEach(doc => {
      const scan = doc.data();
      sumCalories += (scan.totalCalories || 0);

      if (itemsHtml.length < 5) {
        itemsHtml.push(`
           <li class="flex items-center justify-between p-3 rounded-xl bg-white/5 border border-white/5 mb-2">
             <div class="flex flex-col">
               <span class="text-sm font-bold text-gray-200">${scan.foodName}</span>
               <span class="text-[10px] text-gray-400">P:${scan.macros.protein}g | F:${scan.macros.fats}g | C:${scan.macros.carbs}g</span>
             </div>
             <div class="text-teal-300 font-bold">${scan.totalCalories} kcal</div>
           </li>
         `);
      }
    });

    document.getElementById('dailyTotalCalories').textContent = sumCalories;
    document.getElementById('recentScansList').innerHTML = snapshot.empty
      ? `<li class="text-center text-xs text-gray-500 py-4">Belum ada scan hari ini.</li>`
      : itemsHtml.join('');
  });
}

// --- EVENT LISTENERS ---
captureBtn.addEventListener('click', () => {
  analyzeFood(extractAndCompressFrame());
});

fileUpload.addEventListener('change', (e) => {
  const file = e.target.files[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = (event) => {
    const img = new Image();
    img.onload = () => {
      const context = snapshotCanvas.getContext('2d');
      snapshotCanvas.width = img.width;
      snapshotCanvas.height = img.height;
      context.drawImage(img, 0, 0);
      analyzeFood(snapshotCanvas.toDataURL('image/jpeg', 0.7));
    };
    img.src = event.target.result;
  };
  reader.readAsDataURL(file);
});

resetBtn.addEventListener('click', () => {
  resultsView.classList.add('hidden');
  inputView.classList.remove('hidden');
});

document.addEventListener('DOMContentLoaded', () => {
  initCamera();
  initializeAuth();
});