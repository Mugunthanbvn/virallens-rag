import { AuthForm } from '@/components/AuthForm';

export const metadata = { title: 'Sign in · Ask your documents' };

export default function LoginPage() {
  return <AuthForm mode="login" />;
}
