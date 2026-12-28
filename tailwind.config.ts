import type { Config } from 'tailwindcss';

const config: Config = {
  content: ['./sidepanel.html', './src/sidepanel/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        canvas: '#F7F6F2',
        surface: {
          muted: '#EFECE6',
          elevated: '#FFFFFF',
        },
        border: {
          hairline: '#DFDBD2',
          strong: '#C7C1B5',
        },
        ink: {
          primary: '#1C1D20',
          secondary: '#5E616B',
          tertiary: '#8A8D96',
          onAccent: '#FFFFFF',
        },
        accent: {
          primary: '#C8553D',
          hover: '#AE442E',
          tint: '#F8EAE6',
        },
        status: {
          success: '#2D6A56',
          successTint: '#E7F1ED',
          caution: '#B87D2B',
          cautionTint: '#F8F0E1',
          danger: '#B83A3A',
          dangerTint: '#F9E8E8',
        },
      },
      fontFamily: {
        sans: ['"DM Sans"', '-apple-system', 'BlinkMacSystemFont', '"Segoe UI"', 'sans-serif'],
        mono: ['"JetBrains Mono"', 'ui-monospace', 'SFMono-Regular', 'Menlo', 'monospace'],
      },
      borderRadius: {
        sm: '6px',
        md: '8px',
        lg: '12px',
      },
      boxShadow: {
        card: '0 1px 2px rgba(28, 29, 32, 0.04)',
        drawer: '-4px 0 20px rgba(28, 29, 32, 0.08)',
      },
    },
  },
  plugins: [],
};

export default config;
