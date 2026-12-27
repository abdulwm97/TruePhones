/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        studio: {
          950: '#0a0d12',
          900: '#0f141c',
          850: '#141b26',
          800: '#1a2332',
          700: '#253247',
          600: '#33445f',
          500: '#4a5f80',
          400: '#7890b3',
          300: '#a8bad6',
          200: '#d0dced',
          100: '#eaf0f8'
        }
      },
      fontFamily: {
        sans: ['Inter', 'Segoe UI', 'system-ui', 'sans-serif'],
        mono: ['JetBrains Mono', 'Cascadia Code', 'Consolas', 'monospace']
      }
    }
  },
  plugins: []
};
