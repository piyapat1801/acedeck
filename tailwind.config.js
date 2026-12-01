/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{js,ts,jsx,tsx}'],
  theme: {
    extend: {
      colors: {
        canvas: '#0B0F17',
        panel: { DEFAULT: '#131A26', hover: '#1A2332' },
        smooth: { fg: '#10B981', bg: '#065F46' },
        unstable: { fg: '#F59E0B', bg: '#78350F' },
        dead: { fg: '#EF4444', bg: '#7F1D1D' },
      },
      fontFamily: {
        mono: ["'JetBrains Mono'", "'Fira Code'", 'ui-monospace', 'SFMono-Regular', 'monospace'],
      },
    },
  },
  plugins: [],
};
