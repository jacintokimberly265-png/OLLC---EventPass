import { initializeApp, getApps } from "https://www.gstatic.com/firebasejs/12.16.0/firebase-app.js";
import {
  getAuth,
  onAuthStateChanged,
  signInWithEmailAndPassword,
  createUserWithEmailAndPassword,
  signOut,
  sendPasswordResetEmail,
  verifyPasswordResetCode,
  confirmPasswordReset,
  deleteUser,
  EmailAuthProvider,
  reauthenticateWithCredential,
  updatePassword,
} from "https://www.gstatic.com/firebasejs/12.16.0/firebase-auth.js";
import {
  initializeFirestore,
  collection,
  collectionGroup,
  doc,
  getDoc,
  getDocs,
  getCountFromServer,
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
  arrayUnion,
} from "https://www.gstatic.com/firebasejs/12.16.0/firebase-firestore.js";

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

// initializeFirestore (not getFirestore) so we can force long-polling
// instead of the SDK's auto-detected WebChannel streaming transport.
// The streaming transport is what throws the recurring
// "Firestore/Listen/channel... 400 (Bad Request)" console error — it
// gets interfered with by some ad blockers/privacy extensions and
// certain school/corporate network proxies. The SDK usually recovers on
// its own (a retry re-establishes the channel), but forcing long-polling
// avoids the failed request — and the console error — entirely.
// This must be the FIRST thing that touches Firestore for this app;
// calling getFirestore(app) anywhere after this would throw.
export const db = initializeFirestore(app, {
  experimentalForceLongPolling: true,
  useFetchStreams: false,
});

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
  verifyPasswordResetCode,
  confirmPasswordReset,
  deleteUser,
  EmailAuthProvider,
  reauthenticateWithCredential,
  updatePassword,
  collection,
  collectionGroup,
  doc,
  getDoc,
  getDocs,
  getCountFromServer,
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
  arrayUnion,
};