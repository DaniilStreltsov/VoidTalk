import React from 'react';
import { AuthProvider, useAuth } from './contexts/AuthContext';
import { ThemeProvider } from './contexts/ThemeProvider';
import Auth from './components/Auth';
import AdminPanel from './components/AdminPanel';
import { Messenger } from './components/messenger';
import { CryptoProvider } from './contexts/CryptoContext';

import { Toaster } from 'react-hot-toast';
import { useState, useEffect } from 'react';
import { db } from './firebase';
import { doc, onSnapshot } from 'firebase/firestore';

function AppContent() {
    const { currentUser, logout } = useAuth();
    const [sysConfig, setSysConfig] = useState(null);
    const [isBanned, setIsBanned] = useState(false);

    // Live ban check: an admin's ban takes effect immediately, not at next login.
    // (The database rules also block every write from a banned account.)
    useEffect(() => {
        if (!currentUser?.uid) { setIsBanned(false); return; }
        const unsub = onSnapshot(doc(db, "users", currentUser.uid), (snap) => {
            setIsBanned(snap.exists() && snap.data().status === 'banned');
        }, () => { });
        return () => unsub();
    }, [currentUser?.uid]);

    useEffect(() => {
        const unsub = onSnapshot(doc(db, "system", "config"), (snapshot) => {
            if (snapshot.exists()) setSysConfig(snapshot.data());
        });
        return () => unsub();
    }, []);

    if (window.location.pathname === '/admin') {
        if (!currentUser) return <Auth />;
        // AdminPanel checks the role itself; the database rules enforce it.
        return (
            <>
                <AdminPanel />
                <Toaster position="top-center" />
            </>
        );
    }

    if (currentUser && isBanned) {
        return (
            <div className="flex h-screen flex-col items-center justify-center bg-background text-center p-6">
                <h1 className="text-3xl font-bold mb-3 text-foreground">Account suspended</h1>
                <p className="text-muted-foreground max-w-md mb-6">
                    Your account has been suspended for violating the community rules.
                    If you think this is a mistake, contact support.
                </p>
                <button
                    onClick={() => logout()}
                    className="px-4 py-2 rounded-lg bg-primary text-primary-foreground font-medium"
                >
                    Sign out
                </button>
            </div>
        );
    }

    if (sysConfig?.maintenanceMode) {
        return (
            <div className="flex h-screen flex-col items-center justify-center bg-background text-textMain text-center p-6">
                <div className="animate-pulse mb-6">
                    <svg className="h-16 w-16 text-primary mx-auto" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z" />
                    </svg>
                </div>
                <h1 className="text-3xl font-bold mb-3">System Maintenance</h1>
                <p className="text-muted-foreground max-w-md">We are currently undergoing scheduled maintenance. Please check back later.</p>
            </div>
        );
    }

    return (
        <>
            {!currentUser ? <Auth /> : (
                // Calls are negotiated with the end-to-end keys, so they live inside CryptoProvider.
                <CryptoProvider>
                    <CallProvider>
                        <Messenger />
                        <CallScreen />
                    </CallProvider>
                </CryptoProvider>
            )}
            <Toaster
                position="top-center"
                toastOptions={{
                    className: 'glass text-textMain !bg-black/80 !border !border-border',
                    style: {
                        backdropFilter: 'blur(10px)',
                    }
                }}
            />
        </>
    );
}

import { CallProvider } from './contexts/CallContext';
import { CallScreen } from './components/CallScreen';
import { ErrorBoundary } from './components/ErrorBoundary.jsx';
import { LanguageProvider } from './contexts/LanguageContext';

function App() {
    return (
        <ErrorBoundary>
            <ThemeProvider defaultTheme="system" storageKey="vite-ui-theme">
                <LanguageProvider>
                    <AuthProvider>
                        <AppContent />
                    </AuthProvider>
                </LanguageProvider>
            </ThemeProvider>
        </ErrorBoundary>
    );
}

export default App;
