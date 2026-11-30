import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import { applyTheme, type ThemeMode } from '@/theme/tokens'

interface ThemeState {
  mode: ThemeMode
  setMode: (mode: ThemeMode) => void
  toggle: () => void
}

/**
 * Apply a theme everywhere outside React: the live token object, the CSS
 * custom properties (via `data-theme` on <html>) and the browser's own colour
 * scheme for native controls and scrollbars.
 */
export function syncTheme(mode: ThemeMode): void {
  applyTheme(mode)
  if (typeof document !== 'undefined') {
    document.documentElement.dataset.theme = mode
    document.documentElement.style.colorScheme = mode
  }
}

export const useThemeStore = create<ThemeState>()(
  persist(
    (set, get) => ({
      mode: 'dark',
      setMode: (mode) => {
        syncTheme(mode)
        set({ mode })
      },
      toggle: () => {
        const next: ThemeMode = get().mode === 'dark' ? 'light' : 'dark'
        syncTheme(next)
        set({ mode: next })
      },
    }),
    {
      name: 'dam-theme',
      onRehydrateStorage: () => (state) => {
        if (state) syncTheme(state.mode)
      },
    },
  ),
)
