import { AuthForm } from '@/components/AuthForm';

export const metadata = { title: 'Create account · Ask your documents' };

export default function SignupPage() {
  return <AuthForm mode="signup" />;
}
