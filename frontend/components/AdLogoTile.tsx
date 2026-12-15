import React from 'react';
import { Image, Text, View } from 'react-native';
import { getAdLogo } from '../services/adLogos';

export const readableOn = (hex?: string | null) => {
  const h = (hex || '').replace('#', '');
  if (h.length !== 6) return '#FFFFFF';
  const r = parseInt(h.slice(0, 2), 16), g = parseInt(h.slice(2, 4), 16), b = parseInt(h.slice(4, 6), 16);
  return 0.299 * r + 0.587 * g + 0.114 * b > 150 ? '#10151D' : '#FFFFFF';
};

export default function AdLogoTile({
  name, accent, height = 44,
}: { name?: string | null; accent?: string | null; height?: number }) {
  const logo = getAdLogo(name);
  if (logo) {
    const width = logo.wide ? Math.round(height * 1.46) : height;
    return (
      <View style={{ width, height, borderRadius: 12, overflow: 'hidden', backgroundColor: logo.bg, padding: logo.wide ? 0 : 5 }}>
        <Image source={logo.src} style={{ width: '100%', height: '100%' }} resizeMode={logo.wide ? 'cover' : 'contain'} accessibilityLabel={`${name} logo`} />
      </View>
    );
  }
  const bg = accent || '#FFFFFF';
  return (
    <View style={{ width: height, height, borderRadius: 12, backgroundColor: bg, alignItems: 'center', justifyContent: 'center' }}>
      <Text style={{ fontSize: height * 0.45, fontWeight: '800', color: readableOn(bg) }}>{(name || 'A').charAt(0)}</Text>
    </View>
  );
}
