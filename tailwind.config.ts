import type { Config } from "tailwindcss";

export default {
  darkMode: ["class"],
  content: ["./pages/**/*.{ts,tsx}", "./components/**/*.{ts,tsx}", "./app/**/*.{ts,tsx}", "./src/**/*.{ts,tsx}"],
  prefix: "",
  theme: {
    container: {
      center: true,
      padding: "2rem",
      screens: {
        "2xl": "1400px",
      },
    },
    extend: {
      fontFamily: {
        sans: ['Inter', 'sans-serif'],
      },
      colors: {
        border: "hsl(var(--border))",
        // Soft-UI dashboard: grey frame (sidebar + gutters) around a white centre.
        canvas: "hsl(var(--canvas))",
        brand: {
          from: "hsl(var(--brand-from))",
          to: "hsl(var(--brand-to))",
        },
        input: "hsl(var(--input))",
        ring: "hsl(var(--ring))",
        background: "hsl(var(--background))",
        foreground: "hsl(var(--foreground))",
        primary: {
          DEFAULT: "hsl(var(--primary))",
          foreground: "hsl(var(--primary-foreground))",
        },
        secondary: {
          DEFAULT: "hsl(var(--secondary))",
          foreground: "hsl(var(--secondary-foreground))",
        },
        destructive: {
          DEFAULT: "hsl(var(--destructive))",
          foreground: "hsl(var(--destructive-foreground))",
        },
        muted: {
          DEFAULT: "hsl(var(--muted))",
          foreground: "hsl(var(--muted-foreground))",
        },
        accent: {
          DEFAULT: "hsl(var(--accent))",
          foreground: "hsl(var(--accent-foreground))",
        },
        popover: {
          DEFAULT: "hsl(var(--popover))",
          foreground: "hsl(var(--popover-foreground))",
        },
        card: {
          DEFAULT: "hsl(var(--card))",
          foreground: "hsl(var(--card-foreground))",
        },
        sidebar: {
          DEFAULT: "hsl(var(--sidebar-background))",
          foreground: "hsl(var(--sidebar-foreground))",
          primary: "hsl(var(--sidebar-primary))",
          "primary-foreground": "hsl(var(--sidebar-primary-foreground))",
          accent: "hsl(var(--sidebar-accent))",
          "accent-foreground": "hsl(var(--sidebar-accent-foreground))",
          border: "hsl(var(--sidebar-border))",
          ring: "hsl(var(--sidebar-ring))",
        },
        success: {
          DEFAULT: "hsl(var(--success))",
          foreground: "hsl(var(--success-foreground))",
        },
        warning: {
          DEFAULT: "hsl(var(--warning))",
          foreground: "hsl(var(--warning-foreground))",
        },
        info: {
          DEFAULT: "hsl(var(--info))",
          foreground: "hsl(var(--info-foreground))",
        },
        // PeningOrder brand for the public sales landing pages. Prefixed po-
        // (sapphire blue + coral) so existing dashboard utilities are untouched.
        po: {
          blue: '#1059c6',
          'blue-hover': '#0e4fb0',
          'blue-dark': '#0c3f8f',
          coral: '#f95f4e',
          'coral-hover': '#e94b3a',
          ink: '#0a1224',
          'ink-soft': '#3b4763',
          'ink-muted': '#6b7590',
          surface: '#f7f9fc',
          'surface-2': '#eef2f8',
          border: '#e3e8f0',
          'border-strong': '#cbd4e2',
          amber: '#f59e0b',
          danger: '#ef4444',
          success: '#10b981',
        },
      },
      backgroundColor: {
        'po-blue-tint': 'rgba(16, 89, 198, 0.06)',
        'po-blue-soft': 'rgba(16, 89, 198, 0.12)',
        'po-coral-soft': 'rgba(249, 95, 78, 0.10)',
      },
      borderRadius: {
        lg: "var(--radius)",
        md: "calc(var(--radius) - 2px)",
        sm: "calc(var(--radius) - 4px)",
      },
      boxShadow: {
        'xs': 'var(--shadow-xs)',
        'sm': 'var(--shadow-sm)',
        'md': 'var(--shadow-md)',
        'lg': 'var(--shadow-lg)',
        'xl': 'var(--shadow-xl)',
      },
      keyframes: {
        "accordion-down": {
          from: { height: "0" },
          to: { height: "var(--radix-accordion-content-height)" },
        },
        "accordion-up": {
          from: { height: "var(--radix-accordion-content-height)" },
          to: { height: "0" },
        },
        // Page / panel entrance: fade with a slight zoom. No fill-mode, so no transform
        // stays on the element afterwards (a lingering transform would trap position:fixed children).
        "fade-zoom": {
          from: { opacity: "0", transform: "scale(0.985)" },
          to: { opacity: "1", transform: "scale(1)" },
        },
        shimmer: {
          "100%": { transform: "translateX(100%)" },
        },
        // Pending Tracking: a parcel that newly turned problematic (owner 2026-12-04).
        "problem-blink": {
          "0%, 100%": { backgroundColor: "hsl(var(--destructive) / 0.28)" },
          "50%": { backgroundColor: "hsl(var(--destructive) / 0.04)" },
        },
      },
      animation: {
        "accordion-down": "accordion-down 0.2s ease-out",
        "accordion-up": "accordion-up 0.2s ease-out",
        "fade-zoom": "fade-zoom 0.25s ease-out",
        shimmer: "shimmer 1.6s infinite",
        "problem-blink": "problem-blink 1.2s ease-in-out infinite",
      },
    },
  },
  plugins: [require("tailwindcss-animate")],
} satisfies Config;
