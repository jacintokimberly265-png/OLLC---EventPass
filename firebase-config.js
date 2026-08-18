// firebase-config.js
// Central Firebase setup. Every page imports from here — never re-initialize
// the app elsewhere, and never import the SDK directly in another file
// (that was the version mismatch bug from before: 10.12.2 vs 12.16.0).

import { initializeApp } from "https://www.gstatic.com/firebasejs/12.16.0/firebase-app.js";
import {
  getAuth,
  onAuthStateChanged,
  signInWithEmailAndPassword,
  signOut,
} from "https://www.gstatic.com/firebasejs/12.16.0/firebase-auth.js";
import {
  getFirestore,
  collection,
  doc,
  getDoc,
  addDoc,
  updateDoc,
  deleteDoc,
  onSnapshot,
  query,
  orderBy,
  serverTimestamp,
} from "https://www.gstatic.com/firebasejs/12.16.0/firebase-firestore.js";
import {
  getStorage,
  ref,
  uploadBytes,
  getDownloadURL,
} from "https://www.gstatic.com/firebasejs/12.16.0/firebase-storage.js";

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
export const storage = getStorage(app);

export {
  onAuthStateChanged,
  signInWithEmailAndPassword,
  signOut,
  collection,
  doc,
  getDoc,
  addDoc,
  updateDoc,
  deleteDoc,
  onSnapshot,
  query,
  orderBy,
  serverTimestamp,
  ref,
  uploadBytes,
  getDownloadURL,
};