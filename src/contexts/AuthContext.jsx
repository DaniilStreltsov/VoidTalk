import React, { createContext, useContext, useState, useEffect } from 'react';
import { auth, db } from '../firebase';
import { forgetDeviceKeys } from '../lib/e2e';
import {
    createUserWithEmailAndPassword,
    signInWithEmailAndPassword,
    signOut,
    onAuthStateChanged,
    GoogleAuthProvider,
    signInWithPopup,
    RecaptchaVerifier,
    signInWithPhoneNumber
} from 'firebase/auth';
import { doc, setDoc, getDoc, updateDoc, onSnapshot, collection, query, where, getDocs } from 'firebase/firestore';
import { getToken } from 'firebase/messaging';
import { messaging } from '../firebase';

const AuthContext = createContext();

export function useAuth() {
    return useContext(AuthContext);
}

export function AuthProvider({ children }) {
    const [currentUser, setCurrentUser] = useState(null);
    const [loading, setLoading] = useState(true);

    // Check if username is unique
    async function isUsernameUnique(username) {
        const q = query(collection(db, 'users'), where('username', '==', username));
        const querySnapshot = await getDocs(q);
        return querySnapshot.empty;
    }

    // Helper to save user to Firestore
    async function saveUserToFirestore(user, username, phone = '') {
        const userRef = doc(db, 'users', user.uid);
        const userSnap = await getDoc(userRef);

        let fcmToken = '';
        try {
            // Only read the token if already allowed; the prompt itself is shown
            // on a user click (lib/notifications), as browsers require.
            if ('Notification' in window && Notification.permission === 'granted') {
                if (messaging) {
                    fcmToken = await getToken(messaging, {
                        vapidKey: import.meta.env.VITE_FIREBASE_VAPID_KEY
                    });
                }
            }
        } catch (e) {
            console.warn("FCM Token generation failed:", e);
        }

        if (!userSnap.exists()) {
            await setDoc(userRef, {
                uid: user.uid,
                email: user.email || '',
                phone: user.phoneNumber || phone,
                username: username,
                displayName: user.displayName || username,
                fcmToken: fcmToken,
                createdAt: new Date().toISOString()
            });
        } else {
            const existing = userSnap.data();
            const patch = {};
            // Repair profiles that an older app version created with only
            // `lastSeen` (a presence write raced the sign-up and won).
            if (!existing.username) {
                patch.username = username;
                patch.displayName = existing.displayName || user.displayName || username;
                patch.email = existing.email || user.email || '';
                patch.phone = existing.phone || user.phoneNumber || phone;
                if (!existing.createdAt) patch.createdAt = new Date().toISOString();
            }
            if (fcmToken && fcmToken !== existing.fcmToken) patch.fcmToken = fcmToken;
            if (Object.keys(patch).length) await setDoc(userRef, patch, { merge: true });
        }
    }

    // 1. Email/Password
    async function signup(email, password, username) {
        if (!/^[a-z0-9_.]{3,32}$/.test(username)) {
            throw new Error("Usernames can use 3–32 letters, numbers, dots and underscores.");
        }

        // The users collection is only readable when signed in (firestore.rules),
        // so the username check has to run after the account exists. If the
        // name is taken or the profile can't be saved, remove the new account
        // again so no half-created account is left behind.
        const userCredential = await createUserWithEmailAndPassword(auth, email, password);
        try {
            if (!(await isUsernameUnique(username))) {
                const err = new Error("That username is already taken. Please choose another.");
                err.code = 'app/username-taken';
                throw err;
            }
            await saveUserToFirestore(userCredential.user, username);
        } catch (err) {
            await userCredential.user.delete().catch(() => signOut(auth));
            if (err?.code === 'permission-denied') {
                const e = new Error("New registrations are currently closed.");
                e.code = 'app/registration-closed';
                throw e;
            }
            throw err;
        }
        return userCredential;
    }

    function login(email, password) {
        return signInWithEmailAndPassword(auth, email, password);
    }

    // 2. Google Sign In
    async function loginWithGoogle() {
        const provider = new GoogleAuthProvider();
        const result = await signInWithPopup(auth, provider);

        // For Google, we might need a default username based on email/name if they are new.
        // Simplifying by generating a random string appended to their firstname.
        const defaultUsername = result.user.displayName
            ? result.user.displayName.replace(/\s+/g, '').toLowerCase() + Math.floor(Math.random() * 1000)
            : 'user' + Math.floor(Math.random() * 100000);

        await saveUserToFirestore(result.user, defaultUsername);
        return result;
    }

    // 3. Phone Sign In
    function setupRecaptcha(containerId) {
        if (window.recaptchaVerifier) {
            // Check if the container still exists in the DOM. If not, clear the verifier.
            if (!document.getElementById(containerId) && window.recaptchaVerifier.clear) {
                window.recaptchaVerifier.clear();
                window.recaptchaVerifier = null;
            }
        }

        if (!window.recaptchaVerifier) {
            window.recaptchaVerifier = new RecaptchaVerifier(auth, containerId, {
                'size': 'invisible',
            });
        }
    }

    async function loginWithPhone(phoneNumber) {
        const appVerifier = window.recaptchaVerifier;
        return signInWithPhoneNumber(auth, phoneNumber, appVerifier);
    }

    // Signing out also removes this device's encryption key: the next sign-in
    // here needs the encryption passphrase again.
    async function logout() {
        await forgetDeviceKeys();
        return signOut(auth);
    }

    async function refreshUser() {
        const user = auth.currentUser;
        if (!user) return;
        try {
            // Force-reload the Firebase Auth profile (picks up displayName/photoURL changes)
            await user.reload();
            const reloadedUser = auth.currentUser;
            const docSnap = await getDoc(doc(db, 'users', reloadedUser.uid));
            if (docSnap.exists()) {
                setCurrentUser({ ...reloadedUser, ...docSnap.data() });
            } else {
                setCurrentUser(reloadedUser);
            }
        } catch (e) {
            console.error('refreshUser failed', e);
        }
    }

    useEffect(() => {
        let presenceInterval;
        let activityListeners = [];
        let idleTimeout;

        // Remove the previous user's presence listeners. (Returning a cleanup
        // function from the onAuthStateChanged callback does nothing, so after
        // sign-out the old listeners kept writing for a signed-out user.)
        let profileUnsub = null;
        const stopPresence = () => {
            if (profileUnsub) { profileUnsub(); profileUnsub = null; }
            if (idleTimeout) clearTimeout(idleTimeout);
            activityListeners.forEach(listener => {
                if (listener.isDoc) {
                    document.removeEventListener(listener.event, listener.handler);
                } else {
                    window.removeEventListener(listener.event, listener.handler);
                }
            });
            activityListeners = [];
        };

        const unsubscribe = onAuthStateChanged(auth, async (user) => {
            stopPresence();
            try {
                if (user) {
                    // Fetch custom user data from Firestore
                    const docRef = doc(db, 'users', user.uid);
                    const profileKey = (data) => {
                        const { lastSeen, fcmToken, ...rest } = data || {};
                        return JSON.stringify(rest, Object.keys(rest).sort());
                    };
                    let lastProfileKey = '';
                    try {
                        const docSnap = await getDoc(docRef);
                        if (docSnap.exists()) {
                            lastProfileKey = profileKey(docSnap.data());
                            setCurrentUser({ ...user, ...docSnap.data() });
                        } else {
                            setCurrentUser(user);
                        }
                    } catch (firestoreError) {
                        console.error("Failed to fetch user document:", firestoreError);
                        setCurrentUser(user); // Fallback to raw auth user
                    }

                    // Keep the profile live: right after sign-up the document
                    // is written a moment *after* this point, and later edits
                    // (name, photo, ban) should show without a reload.
                    // lastSeen / fcmToken are ignored so the minute-by-minute
                    // presence writes don't re-render the whole app.
                    profileUnsub = onSnapshot(docRef, (snap) => {
                        if (!snap.exists()) return;
                        const key = profileKey(snap.data());
                        if (key === lastProfileKey) return;
                        lastProfileKey = key;
                        if (auth.currentUser?.uid !== user.uid) return;
                        setCurrentUser({ ...auth.currentUser, ...snap.data() });
                    }, () => { /* keep what we have */ });

                    // --- PRESENCE TRACKING ---
                    let lastUpdateTime = 0;
                    let active = true;

                    const updatePresence = async () => {
                        if (!active) return;
                        // Only for the user who is signed in right now
                        if (auth.currentUser?.uid !== user.uid) return;
                        const now = Date.now();
                        // Throttle updates to at most once per minute
                        if (now - lastUpdateTime > 60000) {
                            lastUpdateTime = now;
                            try {
                                // updateDoc, not setDoc: never create the profile here.
                                // Creating it would race with sign-up, which would
                                // then see an "existing" profile and skip saving
                                // the username and display name.
                                await updateDoc(doc(db, 'users', user.uid), {
                                    lastSeen: new Date().toISOString()
                                });
                            } catch (e) {
                                if (e?.code === 'not-found') {
                                    lastUpdateTime = 0; // profile not created yet: retry on next activity
                                } else if (auth.currentUser?.uid === user.uid) {
                                    console.warn("Presence update failed", e);
                                }
                            }
                        }
                    };

                    // Initial update
                    updatePresence();

                    const handleActivity = () => {
                        active = true;
                        updatePresence();
                    };

                    const resetIdle = () => {
                        active = true;
                        if (idleTimeout) clearTimeout(idleTimeout);
                        idleTimeout = setTimeout(() => {
                            active = false;
                        }, 5 * 60 * 1000); // 5 minutes inactivity
                    };

                    const events = ['mousemove', 'keydown', 'click', 'touchstart'];
                    events.forEach(e => {
                        window.addEventListener(e, handleActivity);
                        activityListeners.push({ event: e, handler: handleActivity });
                    });

                    resetIdle();

                    const handleVisibility = () => {
                        if (document.visibilityState === 'visible') {
                            handleActivity();
                            resetIdle();
                        }
                    };
                    document.addEventListener('visibilitychange', handleVisibility);
                    activityListeners.push({ event: 'visibilitychange', handler: handleVisibility, isDoc: true });

                } else {
                    setCurrentUser(null);
                }
            } catch (err) {
                console.error("Critical error in auth state resolution:", err);
                setCurrentUser(null);
            } finally {
                setLoading(false);
            }
        });

        return () => {
            unsubscribe();
            stopPresence();
        };
    }, []);

    const value = {
        currentUser,
        login,
        signup,
        loginWithGoogle,
        setupRecaptcha,
        loginWithPhone,
        logout,
        refreshUser,
        saveUserToFirestore,
        isUsernameUnique
    };

    return (
        <AuthContext.Provider value={value}>
            {!loading && children}
        </AuthContext.Provider>
    );
}
