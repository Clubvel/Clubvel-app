import { ImageSourcePropType } from 'react-native';

export type AdLogo = { src: ImageSourcePropType; bg: string; wide: boolean };

// DEMO ONLY: bundled sample logos. Remove assets/ads before any public release.
const logos: Record<string, AdLogo> = {
  'old mutual': { src: require('../assets/ads/old-mutual.png'), bg: '#FFFFFF', wide: false },
  'standard bank': { src: require('../assets/ads/standard-bank.jpg'), bg: '#FFFFFF', wide: false },
  'sanlam': { src: require('../assets/ads/sanlam.png'), bg: '#FFFFFF', wide: false },
  'nedbank': { src: require('../assets/ads/nedbank.png'), bg: '#006341', wide: true },
  'tymebank': { src: require('../assets/ads/tymebank.jpg'), bg: '#000000', wide: true },
  'absa': { src: require('../assets/ads/absa.png'), bg: '#AF144B', wide: true },
};

export const getAdLogo = (name?: string | null): AdLogo | null =>
  name ? logos[name.trim().toLowerCase()] ?? null : null;
