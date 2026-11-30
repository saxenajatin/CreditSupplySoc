import { create } from 'zustand';

function read(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}
function write(key: string, value: string | null) {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    /* ignore */
  }
}

interface UiState {
  /** null = all branches the user may see */
  branchId: string | null;
  financialYearId: string | null;
  sidebarOpen: boolean;
  setBranch: (id: string | null) => void;
  setFinancialYear: (id: string | null) => void;
  toggleSidebar: (open?: boolean) => void;
}

export const useUi = create<UiState>((set) => ({
  branchId: read('cssl.branch'),
  financialYearId: read('cssl.fy'),
  sidebarOpen: false,
  setBranch: (id) => {
    write('cssl.branch', id);
    set({ branchId: id });
  },
  setFinancialYear: (id) => {
    write('cssl.fy', id);
    set({ financialYearId: id });
  },
  toggleSidebar: (open) => set((s) => ({ sidebarOpen: open ?? !s.sidebarOpen })),
}));

export interface Toast {
  id: number;
  kind: 'success' | 'error' | 'info';
  text: string;
}
interface ToastState {
  toasts: Toast[];
  push: (kind: Toast['kind'], text: string) => void;
  dismiss: (id: number) => void;
}
let nextId = 1;
export const useToasts = create<ToastState>((set) => ({
  toasts: [],
  push: (kind, text) => {
    const id = nextId++;
    set((s) => ({ toasts: [...s.toasts, { id, kind, text }] }));
    setTimeout(() => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })), kind === 'error' ? 8000 : 4000);
  },
  dismiss: (id) => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })),
}));
