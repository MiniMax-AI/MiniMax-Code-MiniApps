import { StrictMode, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Mail, Menu, X } from 'lucide-react';
import { MailView } from './mail/MailView';
import { Toaster } from './ui/toast';
import { Lightbox } from './ui/lightbox';
import { Button } from './ui/button';
import './styles.css';

const queryClient = new QueryClient({
  defaultOptions: {
    queries: { retry: false, staleTime: 15000, refetchOnWindowFocus: true },
    mutations: { retry: false },
  },
});
function App() {
  const [drawer, setDrawer] = useState(false);
  const [container, setContainer] = useState<HTMLElement | null>(null);
  useEffect(() => {
    const media = window.matchMedia('(prefers-color-scheme: dark)');
    const apply = () => document.documentElement.classList.toggle('dark', media.matches);
    apply();
    media.addEventListener('change', apply);
    return () => media.removeEventListener('change', apply);
  }, []);
  return (
    <div className="flex h-dvh flex-col bg-surface text-ink">
      <header className="flex h-12 shrink-0 items-center gap-2 border-b border-line px-3 md:hidden">
        <Button
          aria-label={drawer ? '关闭文件夹' : '打开文件夹'}
          variant="ghost"
          size="icon-sm"
          onClick={() => setDrawer(!drawer)}
        >
          {drawer ? <X /> : <Menu />}
        </Button>
        <Mail className="size-4" />
        <span className="text-sm font-medium">邮箱</span>
      </header>
      <main className="min-h-0 flex-1">
        <MailView
          mobileDrawerOpen={drawer}
          drawerContainer={container ?? undefined}
          onMobileDrawerClose={() => setDrawer(false)}
        />
      </main>
      {drawer && (
        <aside
          className="absolute bottom-0 left-0 top-12 z-40 flex w-64 border-r border-line bg-surface shadow-xl md:hidden"
          ref={setContainer}
          aria-label="邮箱文件夹"
        />
      )}
      <Toaster />
      <Lightbox />
    </div>
  );
}
createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <App />
    </QueryClientProvider>
  </StrictMode>,
);
