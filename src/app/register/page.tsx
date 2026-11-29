'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { useAuth } from '@/contexts/AuthContext';
import {
    AuthShell, AuthCard, AuthAlert, AuthField, PasswordInput, SubmitButton, GoogleButton, OrLine, Reassurance,
    ArrowLeft, icons, authStyles as s, looksLikeEmail,
} from '@/components/auth/AuthShell';

const SUBJECTS = ['Biology', 'Chemistry', 'Physics', 'Mathematics', 'Logic', 'General Knowledge', 'Reading'];
const STEPS = [
    { eyebrow: 'New student', title: <>Create your <em>account</em></>, sub: 'Free to start. Practise by topic and difficulty from day one.' },
    { eyebrow: 'Your exam', title: <>Your <em>exam</em></>, sub: 'This helps us shape your study plan. You can change it later.' },
    { eyebrow: 'Your focus', title: <>Pick your <em>focus</em></>, sub: 'Choose the subjects you want to work on most.' },
];

type Errors = Partial<Record<'firstName' | 'lastName' | 'email' | 'password', string>>;

export default function RegisterPage() {
    const router = useRouter();
    const { signUp, signInWithGoogle, updateProfile } = useAuth();
    const [step, setStep] = useState(1);
    const [error, setError] = useState('');
    const [errors, setErrors] = useState<Errors>({});
    const [loading, setLoading] = useState(false);
    const [formData, setFormData] = useState({
        firstName: '', lastName: '', email: '', password: '',
        examDate: '', studyHours: '2', subjects: [] as string[],
    });
    const set = (key: keyof typeof formData) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => {
        setFormData(p => ({ ...p, [key]: e.target.value }));
        if (errors[key as keyof Errors]) setErrors(p => ({ ...p, [key]: undefined }));
    };

    const toggleSubject = (subject: string) => {
        setFormData(prev => ({
            ...prev,
            subjects: prev.subjects.includes(subject) ? prev.subjects.filter(x => x !== subject) : [...prev.subjects, subject],
        }));
    };

    const checkAccountDetails = (): boolean => {
        const next: Errors = {};
        if (!formData.firstName.trim()) next.firstName = 'Enter your first name.';
        if (!formData.lastName.trim()) next.lastName = 'Enter your last name.';
        if (!formData.email.trim()) next.email = 'Enter your email.';
        else if (!looksLikeEmail(formData.email)) next.email = 'That email doesn’t look quite right. Check for a typo?';
        if (formData.password.length < 6) next.password = 'Use at least 6 characters.';
        setErrors(next);
        return Object.keys(next).length === 0;
    };

    const handleSubmit = async (e: React.FormEvent) => {
        e.preventDefault();
        setError('');

        if (step === 1 && !checkAccountDetails()) return;
        if (step < 3) {
            setStep(step + 1);
            return;
        }

        // Final step — create account
        setLoading(true);

        const { error: signUpError } = await signUp(formData.email.trim(), formData.password, {
            first_name: formData.firstName.trim(),
            last_name: formData.lastName.trim(),
        });

        if (signUpError) {
            setError(signUpError.message);
            setLoading(false);
            return;
        }

        // Wait a moment for the trigger to create the profile, then update it
        await new Promise(resolve => setTimeout(resolve, 1000));

        await updateProfile({
            first_name: formData.firstName.trim(),
            last_name: formData.lastName.trim(),
            exam_date: formData.examDate || null,
            daily_study_hours: parseInt(formData.studyHours),
            focus_subjects: formData.subjects,
        });

        router.push('/dashboard');
    };

    const handleGoogleSignUp = async () => {
        setError('');
        const { error } = await signInWithGoogle();
        if (error) setError(error.message);
    };

    const current = STEPS[step - 1];
    return (
        <AuthShell prompt="Already have an account?" link={{ href: '/login', label: 'Sign in' }}>
            <AuthCard
                eyebrow={<>
                    Step {step} of 3 · {current.eyebrow}
                    <span className={s.steps} aria-hidden="true">
                        {[1, 2, 3].map(i => <span key={i} className={i < step ? s.done : i === step ? s.now : ''} />)}
                    </span>
                </>}
                title={current.title}
                sub={current.sub}
            >
                {error && <AuthAlert>{error}</AuthAlert>}

                <form onSubmit={handleSubmit} noValidate>
                    {step === 1 && (
                        <>
                            <GoogleButton onClick={handleGoogleSignUp}>Sign up with Google</GoogleButton>
                            <OrLine>or sign up with email</OrLine>
                            <div className={s.row2}>
                                <AuthField id="firstName" label="First name" icon={icons.user} error={errors.firstName}>
                                    <input id="firstName" autoComplete="given-name" placeholder="Giulia" value={formData.firstName} onChange={set('firstName')} aria-invalid={!!errors.firstName} />
                                </AuthField>
                                <AuthField id="lastName" label="Last name" icon={icons.user} error={errors.lastName}>
                                    <input id="lastName" autoComplete="family-name" placeholder="Rossi" value={formData.lastName} onChange={set('lastName')} aria-invalid={!!errors.lastName} />
                                </AuthField>
                            </div>
                            <AuthField id="email" label="Email" icon={icons.mail} error={errors.email}>
                                <input id="email" type="email" inputMode="email" autoComplete="email" autoCapitalize="off" spellCheck={false} placeholder="you@example.com" value={formData.email} onChange={set('email')} aria-invalid={!!errors.email} />
                            </AuthField>
                            <AuthField id="password" label="Password" icon={icons.lock} error={errors.password} hint="At least 6 characters.">
                                <PasswordInput id="password" autoComplete="new-password" placeholder="Choose a password" value={formData.password} onChange={set('password')} aria-invalid={!!errors.password} />
                            </AuthField>
                        </>
                    )}

                    {step === 2 && (
                        <>
                            <AuthField id="examDate" label="IMAT exam date" icon={icons.calendar} hint="Not sure yet? Leave it empty.">
                                <input id="examDate" type="date" value={formData.examDate} onChange={set('examDate')} />
                            </AuthField>
                            <AuthField id="studyHours" label="Daily study time" icon={icons.clock}>
                                <select id="studyHours" value={formData.studyHours} onChange={set('studyHours')}>
                                    <option value="1">1 hour</option>
                                    <option value="2">2 hours</option>
                                    <option value="3">3 hours</option>
                                    <option value="4">4+ hours</option>
                                </select>
                            </AuthField>
                        </>
                    )}

                    {step === 3 && (
                        <div className={s.chips} role="group" aria-label="Focus subjects">
                            {SUBJECTS.map(subject => (
                                <button key={subject} type="button" className={s.chip} aria-pressed={formData.subjects.includes(subject)} onClick={() => toggleSubject(subject)}>
                                    <i aria-hidden="true" />{subject}
                                </button>
                            ))}
                        </div>
                    )}

                    <div className={s.actions}>
                        {step > 1 && (
                            <button type="button" className={s.back} onClick={() => setStep(step - 1)} disabled={loading}>
                                <ArrowLeft /> Back
                            </button>
                        )}
                        <SubmitButton loading={loading} loadingLabel="Creating your account…">
                            {step < 3 ? 'Continue' : 'Create account'}
                        </SubmitButton>
                    </div>
                    {step === 1 && <Reassurance>Your progress saves automatically on all your devices.</Reassurance>}
                </form>
            </AuthCard>
        </AuthShell>
    );
}
