'use client';

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useState } from 'react';
import { Toaster } from 'sonner';

/** Server-data cache and toasts for the whole app. */
export function Providers({ children }: { children: React.ReactNode }) {
  const [client] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          // Errors are shown where they happen; a 401 already sends the browser to /login.
          // No refetch on focus, so a reload can't race an answer that is still streaming in.
          queries: { retry: false, refetchOnWindowFocus: false },
          mutations: { retry: false },
        },
      }),
  );
  return (
    <QueryClientProvider client={client}>
      {children}
      <Toaster
        position="bottom-center"
        offset={{ bottom: 80 }}
        mobileOffset={{ bottom: 80 }}
        expand
        duration={8000}
        closeButton
        toastOptions={{
          unstyled: true,
          classNames: {
            toast: 'flex w-full items-start gap-2 rounded-lg px-3.5 py-2.5 text-sm text-white shadow-lg',
            default: 'bg-stone-800',
            error: 'bg-red-800',
            content: 'min-w-0 flex-1 break-words',
            icon: 'hidden',
            closeButton:
              'order-last -mr-1 flex h-5 w-5 shrink-0 items-center justify-center rounded text-white/70 hover:text-white',
          },
        }}
      />
    </QueryClientProvider>
  );
}
