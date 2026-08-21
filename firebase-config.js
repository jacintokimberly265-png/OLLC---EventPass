// firebase-config.js
// Central Firebase setup. Every page imports from here — never re-initialize
// the app elsewhere, and never import the SDK directly in another file
// (that was the version mismatch bug from before: 10.12.2 vs 12.16.0).

import { initializeApp, getApps } from "https://www.gstatic.com/firebasejs/12.16.0/firebase-app.js";
import {
  getAuth,
  onAuthStateChanged,
  signInWithEmailAndPassword,
  createUserWithEmailAndPassword,
  signOut,
  sendPasswordResetEmail,  
} from "https://www.gstatic.com/firebasejs/12.16.0/firebase-auth.js";
import {
  getFirestore,
  collection,
  collectionGroup,
  doc,
  getDoc,
  getDocs,
  addDoc,
  setDoc,
  updateDoc,
  deleteDoc,
  deleteField,
  onSnapshot,
  query,
  where,
  orderBy,
  limit,
  serverTimestamp,
  writeBatch,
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

// ---------------------------------------------------------------------------
// SECONDARY AUTH INSTANCE
// For flows that need to create a Firebase Auth account for someone else
// (e.g. People Admin provisioning a staff login) without signing the
// current admin out of their own session. Kept centralized here — not in
// the calling page — so every file still only ever touches the SDK through
// this one file, never imports it directly, and firebaseConfig itself never
// has to be exported raw.
// ---------------------------------------------------------------------------
export function getSecondaryAuth() {
  const existing = getApps().find((a) => a.name === "Secondary");
  const secondaryApp = existing || initializeApp(firebaseConfig, "Secondary");
  return getAuth(secondaryApp);
}

export {
  onAuthStateChanged,
  signInWithEmailAndPassword,
  createUserWithEmailAndPassword,
  signOut,
  sendPasswordResetEmail,
  collection,
  collectionGroup,
  doc,
  getDoc,
  getDocs,
  addDoc,
  setDoc,
  updateDoc,
  deleteDoc,
  deleteField,
  onSnapshot,
  query,
  where,
  orderBy,
  limit,
  serverTimestamp,
  writeBatch,
  ref,
  uploadBytes,
  getDownloadURL,
};