import Svg, { Circle, Path } from 'react-native-svg';

/** Small line icons for the tab bar (drawn with react-native-svg; no icon font needed). */
type P = { color: string; size?: number };
const base = (size: number, color: string) => ({
  width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: color, strokeWidth: 2, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const,
});

export const HomeIcon = ({ color, size = 24 }: P) => (
  <Svg {...base(size, color)}><Path d="M3 10.5 12 3l9 7.5" /><Path d="M5 9.5V21h14V9.5" /><Path d="M10 21v-6h4v6" /></Svg>
);
export const PeopleIcon = ({ color, size = 24 }: P) => (
  <Svg {...base(size, color)}><Circle cx={9} cy={8} r={3.5} /><Path d="M2.5 20c.8-3.5 3.4-5.5 6.5-5.5s5.7 2 6.5 5.5" /><Path d="M16 4.8a3.5 3.5 0 0 1 0 6.4" /><Path d="M18 14.8c1.8.7 3 2.5 3.5 5.2" /></Svg>
);
export const SyncIcon = ({ color, size = 24 }: P) => (
  <Svg {...base(size, color)}><Path d="M20 11a8 8 0 0 0-14.3-4.9L4 8" /><Path d="M4 3v5h5" /><Path d="M4 13a8 8 0 0 0 14.3 4.9L20 16" /><Path d="M20 21v-5h-5" /></Svg>
);
export const MenuIcon = ({ color, size = 24 }: P) => (
  <Svg {...base(size, color)}><Path d="M4 6h16" /><Path d="M4 12h16" /><Path d="M4 18h16" /></Svg>
);
