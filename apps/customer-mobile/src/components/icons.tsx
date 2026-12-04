import Svg, { Circle, Path } from 'react-native-svg';

/** Small line icons for the tab bar (drawn with react-native-svg; no icon font needed). */
type P = { color: string; size?: number };
const base = (size: number, color: string) => ({
  width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: color, strokeWidth: 2, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const,
});

export const HomeIcon = ({ color, size = 24 }: P) => (
  <Svg {...base(size, color)}><Path d="M3 10.5 12 3l9 7.5" /><Path d="M5 9.5V21h14V9.5" /><Path d="M10 21v-6h4v6" /></Svg>
);
export const MenuIcon = ({ color, size = 24 }: P) => (
  <Svg {...base(size, color)}><Path d="M4 6h16" /><Path d="M4 12h16" /><Path d="M4 18h16" /></Svg>
);
export const WalletIcon = ({ color, size = 24 }: P) => (
  <Svg {...base(size, color)}><Path d="M3 7h15a3 3 0 0 1 3 3v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7Z" /><Path d="M3 7l12-4v4" /><Circle cx={16.5} cy={14} r={1.2} /></Svg>
);
export const ChatIcon = ({ color, size = 24 }: P) => (
  <Svg {...base(size, color)}><Path d="M4 5h16v11H9l-5 4V5Z" /><Path d="M8 9.5h8" /><Path d="M8 12.5h5" /></Svg>
);
