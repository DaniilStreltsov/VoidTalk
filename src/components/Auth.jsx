import React, { useState, useEffect } from 'react';
import { useAuth } from '../contexts/AuthContext';
import { useTheme } from '../contexts/ThemeProvider';
import {
    Loader2, Mail, Lock, AtSign, Phone, Eye, EyeOff, MessageCircle, ShieldCheck,
    Video, Users, Sun, Moon, ArrowLeft, KeyRound,
} from 'lucide-react';
import { db } from '../firebase';
import { doc, onSnapshot } from 'firebase/firestore';
import { cn } from '../lib/utils';

// Firebase error codes -> short, human messages (never echo raw SDK text).
function friendlyError(err, fallback) {
    const code = err?.code || '';
    const map = {
        'auth/invalid-credential': 'Wrong email or password.',
        'auth/invalid-login-credentials': 'Wrong email or password.',
        'auth/wrong-password': 'Wrong email or password.',
        'auth/user-not-found': 'Wrong email or password.',
        'auth/invalid-email': 'That email address doesn’t look right.',
        'auth/email-already-in-use': 'An account with this email already exists. Try signing in.',
        'auth/weak-password': 'Choose a password with at least 6 characters.',
        'auth/too-many-requests': 'Too many attempts. Please wait a moment and try again.',
        'auth/network-request-failed': 'No connection. Check your internet and try again.',
        'auth/popup-closed-by-user': 'The Google window was closed before signing in.',
        'auth/cancelled-popup-request': 'The Google window was closed before signing in.',
        'auth/popup-blocked': 'Your browser blocked the Google window. Allow pop-ups and try again.',
        'auth/invalid-phone-number': 'Enter the number in international format, e.g. +44 7700 900123.',
        'auth/missing-phone-number': 'Enter your phone number.',
        'auth/invalid-verification-code': 'That code is not correct.',
        'auth/code-expired': 'That code has expired. Request a new one.',
        'auth/user-disabled': 'This account has been disabled.',
    };
    if (map[code]) return map[code];
    // Our own validation errors (no code, or an 'app/...' code)
    if (err?.message && (!code || code.startsWith('app/'))) return err.message;
    console.error('[Auth]', err); // keep the real reason in the console for debugging
    return fallback;
}

function Field({ icon: Icon, label, children, trailing }) {
    return (
        <label className="block">
            <span className="mb-1.5 block text-xs font-medium text-muted-foreground">{label}</span>
            <span className="relative flex items-center">
                <Icon className="pointer-events-none absolute left-3.5 h-4 w-4 text-muted-foreground" />
                {children}
                {trailing}
            </span>
        </label>
    );
}

const inputClass =
    'h-11 w-full rounded-xl border border-input bg-background pl-10 pr-3 text-sm text-foreground ' +
    'placeholder:text-muted-foreground/70 outline-none transition ' +
    'focus:border-primary focus:ring-4 focus:ring-primary/15 disabled:opacity-60';

function PrimaryButton({ loading, children, ...props }) {
    return (
        <button
            {...props}
            className="flex h-11 w-full items-center justify-center gap-2 rounded-xl bg-primary text-sm font-semibold text-primary-foreground shadow-lg shadow-primary/25 transition hover:brightness-110 active:scale-[0.99] disabled:cursor-not-allowed disabled:opacity-60"
        >
            {loading ? <Loader2 className="h-5 w-5 animate-spin" /> : children}
        </button>
    );
}

function BrandPanel() {
    const features = [
        { icon: ShieldCheck, title: 'End-to-end encrypted', text: 'Only you and the people you talk to can read your messages.' },
        { icon: Video, title: 'Voice & video calls', text: 'Crystal-clear calls, one-to-one or with the whole group.' },
        { icon: Users, title: 'Groups & stories', text: 'Chat with friends, share files and keep up with updates.' },
    ];
    return (
        <aside className="relative hidden overflow-hidden bg-gradient-to-br from-sky-500 via-blue-600 to-indigo-700 text-white lg:flex lg:w-[46%] lg:flex-col lg:justify-between lg:p-12 xl:p-16">
            {/* soft shapes */}
            <div className="pointer-events-none absolute -left-24 -top-24 h-96 w-96 rounded-full bg-white/10 blur-3xl" />
            <div className="pointer-events-none absolute -bottom-32 -right-16 h-[28rem] w-[28rem] rounded-full bg-indigo-300/20 blur-3xl" />

            <div className="relative flex items-center gap-3">
                <div className="flex h-11 w-11 items-center justify-center rounded-2xl bg-white/15 backdrop-blur">
                    <MessageCircle className="h-6 w-6" />
                </div>
                <span className="text-xl font-semibold tracking-tight">VoidTalk</span>
            </div>

            <div className="relative">
                <h2 className="max-w-md text-4xl font-bold leading-tight tracking-tight xl:text-5xl">
                    Messages that stay between you.
                </h2>
                <p className="mt-4 max-w-md text-base text-white/80">
                    A fast, private messenger for the people who matter.
                </p>

                {/* Little chat preview */}
                <div className="mt-10 max-w-sm space-y-2.5" aria-hidden>
                    <div className="w-fit max-w-[80%] rounded-2xl rounded-bl-md bg-white/95 px-4 py-2 text-sm text-slate-800 shadow-lg">
                        Did you get the photos? 📸
                    </div>
                    <div className="ml-auto w-fit max-w-[80%] rounded-2xl rounded-br-md bg-sky-300/90 px-4 py-2 text-sm text-slate-900 shadow-lg">
                        Yes! They look amazing 😍
                    </div>
                    <div className="w-fit rounded-2xl rounded-bl-md bg-white/95 px-4 py-2 text-sm text-slate-800 shadow-lg">
                        Call you in 5?
                    </div>
                </div>
            </div>

            <ul className="relative grid gap-5">
                {features.map(({ icon: Icon, title, text }) => (
                    <li key={title} className="flex items-start gap-3.5">
                        <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-white/15">
                            <Icon className="h-[18px] w-[18px]" />
                        </div>
                        <div>
                            <p className="text-sm font-semibold">{title}</p>
                            <p className="text-sm text-white/75">{text}</p>
                        </div>
                    </li>
                ))}
            </ul>
        </aside>
    );
}

const Auth = () => {
    const { login, signup, loginWithGoogle, setupRecaptcha, loginWithPhone, saveUserToFirestore } = useAuth();
    const { theme, setTheme } = useTheme();
    const isDark = theme === 'dark' || (theme === 'system' && typeof window !== 'undefined' && window.matchMedia('(prefers-color-scheme: dark)').matches);

    const [method, setMethod] = useState('email'); // 'email' | 'phone'
    const [isLogin, setIsLogin] = useState(true);
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState('');
    const [sysConfig, setSysConfig] = useState({ registrationOpen: true });

    useEffect(() => {
        const unsub = onSnapshot(doc(db, "system", "config"), (snapshot) => {
            if (snapshot.exists()) {
                setSysConfig(snapshot.data());
                if (snapshot.data().registrationOpen === false) {
                    setIsLogin(true); // Force them back into login
                }
            }
        }, () => { /* not readable before sign-in: keep defaults */ });
        return () => unsub();
    }, []);

    // Form states
    const [email, setEmail] = useState('');
    const [password, setPassword] = useState('');
    const [showPassword, setShowPassword] = useState(false);
    const [username, setUsername] = useState('');
    const [phone, setPhone] = useState('');
    const [verificationCode, setVerificationCode] = useState('');
    const [confirmationResult, setConfirmationResult] = useState(null);

    useEffect(() => {
        if (method === 'phone' && !confirmationResult) {
            // Need a tiny delay for the DOM to render the div
            const timer = setTimeout(() => {
                const container = document.getElementById('recaptcha-container');
                if (container) {
                    try {
                        setupRecaptcha('recaptcha-container');
                    } catch (e) {
                        console.error("Recaptcha setup error:", e);
                    }
                }
            }, 100);
            return () => clearTimeout(timer);
        }
    }, [method, confirmationResult, setupRecaptcha]);

    const switchMethod = (m) => {
        setMethod(m);
        setConfirmationResult(null);
        setVerificationCode('');
        setError('');
    };

    const handleSubmitEmail = async (e) => {
        e.preventDefault();
        setError('');

        if (!isLogin && sysConfig?.registrationOpen === false) {
            setError('New user registrations are currently disabled.');
            return;
        }

        setLoading(true);
        try {
            if (isLogin) {
                await login(email, password);
            } else {
                if (!username.trim()) throw new Error('Username is required.');
                await signup(email, password, username.trim().replace(/^@/, '').toLowerCase());
            }
        } catch (err) {
            setError(friendlyError(err, isLogin ? 'Could not sign in. Please try again.' : 'Could not create the account. Please try again.'));
        }
        setLoading(false);
    };

    const handleGoogle = async () => {
        setError('');
        setLoading(true);
        try {
            await loginWithGoogle();
        } catch (err) {
            setError(friendlyError(err, 'Google sign-in failed. Please try again.'));
        }
        setLoading(false);
    };

    const handleSendCode = async (e) => {
        e.preventDefault();
        setError('');
        setLoading(true);
        try {
            const result = await loginWithPhone(phone);
            setConfirmationResult(result);
        } catch (err) {
            setError(friendlyError(err, 'Failed to send the verification code.'));
        }
        setLoading(false);
    };

    const handleVerifyCode = async (e) => {
        e.preventDefault();
        if (!confirmationResult) return;
        setError('');
        setLoading(true);
        try {
            const credential = await confirmationResult.confirm(verificationCode);
            const defaultUsername = 'user' + credential.user.uid.substring(0, 6).toLowerCase();
            await saveUserToFirestore(credential.user, defaultUsername, phone);
        } catch (err) {
            setError(friendlyError(err, 'That code is not correct.'));
        }
        setLoading(false);
    };

    const registrationOpen = sysConfig?.registrationOpen !== false;
    const heading = method === 'phone'
        ? (confirmationResult ? 'Enter the code' : 'Sign in with phone')
        : (isLogin ? 'Welcome back' : 'Create your account');
    const subheading = method === 'phone'
        ? (confirmationResult ? `We sent a 6-digit code to ${phone}.` : 'We’ll text you a one-time code.')
        : (isLogin ? 'Sign in to continue to VoidTalk.' : 'It only takes a minute.');

    return (
        <div className="flex min-h-[100dvh] bg-background text-foreground">
            <BrandPanel />

            <main className="relative flex flex-1 flex-col items-center justify-center px-5 py-10 sm:px-8">
                {/* Theme toggle */}
                <button
                    type="button"
                    onClick={() => setTheme(isDark ? 'light' : 'dark')}
                    className="absolute right-4 top-4 flex h-10 w-10 items-center justify-center rounded-full text-muted-foreground transition hover:bg-muted hover:text-foreground"
                    aria-label={isDark ? 'Switch to light mode' : 'Switch to dark mode'}
                >
                    {isDark ? <Sun className="h-5 w-5" /> : <Moon className="h-5 w-5" />}
                </button>

                {/* Soft glow behind the form on small screens */}
                <div className="pointer-events-none absolute inset-x-0 top-0 h-72 bg-gradient-to-b from-primary/10 to-transparent lg:hidden" />

                <div className="relative w-full max-w-sm animate-in fade-in slide-in-from-bottom-2 duration-500">
                    {/* Logo (mobile / tablet) */}
                    <div className="mb-8 flex flex-col items-center lg:hidden">
                        <div className="flex h-16 w-16 items-center justify-center rounded-[22px] bg-gradient-to-br from-sky-500 to-indigo-600 text-white shadow-xl shadow-primary/30">
                            <MessageCircle className="h-8 w-8" />
                        </div>
                        <p className="mt-3 text-lg font-semibold tracking-tight">VoidTalk</p>
                    </div>

                    <div className="mb-6">
                        {method === 'phone' && confirmationResult && (
                            <button
                                type="button"
                                onClick={() => { setConfirmationResult(null); setVerificationCode(''); setError(''); }}
                                className="mb-3 -ml-1 flex items-center gap-1 rounded-lg px-1 py-0.5 text-sm text-muted-foreground transition hover:text-foreground"
                            >
                                <ArrowLeft className="h-4 w-4" /> Change number
                            </button>
                        )}
                        <h1 className="text-2xl font-bold tracking-tight">{heading}</h1>
                        <p className="mt-1 text-sm text-muted-foreground">{subheading}</p>
                    </div>

                    {/* Method switch */}
                    <div className="mb-5 grid grid-cols-2 rounded-xl bg-muted p-1" role="tablist">
                        {[
                            { id: 'email', label: 'Email', icon: Mail },
                            { id: 'phone', label: 'Phone', icon: Phone },
                        ].map(({ id, label, icon: Icon }) => (
                            <button
                                key={id}
                                type="button"
                                role="tab"
                                aria-selected={method === id}
                                onClick={() => switchMethod(id)}
                                className={cn(
                                    'flex h-9 items-center justify-center gap-2 rounded-lg text-sm font-medium transition',
                                    method === id
                                        ? 'bg-background text-foreground shadow-sm'
                                        : 'text-muted-foreground hover:text-foreground'
                                )}
                            >
                                <Icon className="h-4 w-4" />
                                {label}
                            </button>
                        ))}
                    </div>

                    {error && (
                        <div role="alert" className="mb-4 rounded-xl border border-red-500/30 bg-red-500/10 px-3.5 py-2.5 text-sm text-red-600 dark:text-red-400">
                            {error}
                        </div>
                    )}

                    {/* Email */}
                    {method === 'email' && (
                        <form onSubmit={handleSubmitEmail} className="space-y-3.5">
                            {!isLogin && (
                                <Field icon={AtSign} label="Username">
                                    <input
                                        type="text"
                                        value={username}
                                        onChange={(e) => setUsername(e.target.value.replace(/^@/, '').toLowerCase().replace(/[^a-z0-9_.]/g, ''))}
                                        placeholder="username"
                                        minLength={3}
                                        maxLength={32}
                                        autoComplete="username"
                                        autoCapitalize="none"
                                        spellCheck={false}
                                        className={inputClass}
                                        required
                                    />
                                </Field>
                            )}
                            <Field icon={Mail} label="Email">
                                <input
                                    type="email"
                                    value={email}
                                    onChange={(e) => setEmail(e.target.value)}
                                    placeholder="name@example.com"
                                    autoComplete="email"
                                    className={inputClass}
                                    required
                                />
                            </Field>
                            <Field
                                icon={Lock}
                                label="Password"
                                trailing={
                                    <button
                                        type="button"
                                        onClick={() => setShowPassword((v) => !v)}
                                        className="absolute right-2 flex h-8 w-8 items-center justify-center rounded-lg text-muted-foreground transition hover:text-foreground"
                                        aria-label={showPassword ? 'Hide password' : 'Show password'}
                                    >
                                        {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                                    </button>
                                }
                            >
                                <input
                                    type={showPassword ? 'text' : 'password'}
                                    value={password}
                                    onChange={(e) => setPassword(e.target.value)}
                                    placeholder={isLogin ? 'Your password' : 'At least 6 characters'}
                                    autoComplete={isLogin ? 'current-password' : 'new-password'}
                                    className={cn(inputClass, 'pr-11')}
                                    required
                                    minLength={6}
                                />
                            </Field>

                            <div className="pt-1.5">
                                <PrimaryButton type="submit" disabled={loading} loading={loading}>
                                    {isLogin ? 'Sign in' : 'Create account'}
                                </PrimaryButton>
                            </div>
                        </form>
                    )}

                    {/* Phone */}
                    {method === 'phone' && (
                        !confirmationResult ? (
                            <form onSubmit={handleSendCode} className="space-y-3.5">
                                <Field icon={Phone} label="Phone number">
                                    <input
                                        type="tel"
                                        value={phone}
                                        onChange={(e) => setPhone(e.target.value)}
                                        placeholder="+1 234 567 890"
                                        autoComplete="tel"
                                        className={inputClass}
                                        required
                                    />
                                </Field>
                                <div id="recaptcha-container" className="flex justify-center empty:hidden"></div>
                                <div className="pt-1.5">
                                    <PrimaryButton type="submit" disabled={loading || !phone} loading={loading}>
                                        Send code
                                    </PrimaryButton>
                                </div>
                            </form>
                        ) : (
                            <form onSubmit={handleVerifyCode} className="space-y-3.5">
                                <Field icon={KeyRound} label="Verification code">
                                    <input
                                        type="text"
                                        inputMode="numeric"
                                        autoComplete="one-time-code"
                                        value={verificationCode}
                                        onChange={(e) => setVerificationCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                                        placeholder="••••••"
                                        className={cn(inputClass, 'font-mono text-base tracking-[0.5em]')}
                                        required
                                        maxLength={6}
                                        autoFocus
                                    />
                                </Field>
                                <div className="pt-1.5">
                                    <PrimaryButton type="submit" disabled={loading || verificationCode.length < 6} loading={loading}>
                                        Verify & sign in
                                    </PrimaryButton>
                                </div>
                            </form>
                        )
                    )}

                    {/* Divider */}
                    <div className="my-5 flex items-center gap-3">
                        <div className="h-px flex-1 bg-border" />
                        <span className="text-xs text-muted-foreground">or</span>
                        <div className="h-px flex-1 bg-border" />
                    </div>

                    <button
                        type="button"
                        onClick={handleGoogle}
                        disabled={loading}
                        className="flex h-11 w-full items-center justify-center gap-3 rounded-xl border border-input bg-background text-sm font-medium text-foreground transition hover:bg-muted disabled:opacity-60"
                    >
                        <img src="/assets/google_logo.png" alt="" className="pointer-events-none h-5 w-5" />
                        Continue with Google
                    </button>

                    {method === 'email' && registrationOpen && (
                        <p className="mt-6 text-center text-sm text-muted-foreground">
                            {isLogin ? 'New to VoidTalk?' : 'Already have an account?'}{' '}
                            <button
                                type="button"
                                onClick={() => { setIsLogin(!isLogin); setError(''); }}
                                className="font-semibold text-primary hover:underline"
                            >
                                {isLogin ? 'Create an account' : 'Sign in'}
                            </button>
                        </p>
                    )}

                    <p className="mt-8 flex items-center justify-center gap-1.5 text-xs text-muted-foreground">
                        <ShieldCheck className="h-3.5 w-3.5" />
                        Your messages are end-to-end encrypted
                    </p>
                </div>
            </main>
        </div>
    );
};

export default Auth;
