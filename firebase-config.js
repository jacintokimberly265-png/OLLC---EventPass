import { initializeApp } from "https://www.gstatic.com/firebasejs/12.16.0/firebase-app.js";
import { getAuth } from "https://www.gstatic.com/firebasejs/12.16.0/firebase-auth.js";
import { getFirestore } from "https://www.gstatic.com/firebasejs/12.16.0/firebase-firestore.js";

const firebaseConfig = {
  apiKey: "AIzaSyCQ95b3sxq9Jpa0yvkh_kYAtcgM54naqOY",
  authDomain: "ollc-eventpass.firebaseapp.com",
  projectId: "ollc-eventpass",
  storageBucket: "ollc-eventpass.firebasestorage.app",
  messagingSenderId: "22526190119",
  appId: "1:22526190119:web:5a378975c8ba5855272402",
  measurementId: "G-HVLDXQNEQF"
};

const app = initializeApp(firebaseConfig);

export const auth = getAuth(app);
export const db = getFirestore(app);