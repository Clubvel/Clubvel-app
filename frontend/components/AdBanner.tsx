import React, { useEffect, useState } from 'react';
import { View, Text, StyleSheet, TouchableOpacity } from 'react-native';
import { Colors } from '../constants/Colors';

type Advertiser = {
  brand: string;
  initials: string;
  title: string;
  body: string;
  cta: string;
  brandColor: string;
  brandText: string;
};

const DEMO_ADS: Advertiser[] = [
  { brand: 'FNB', initials: 'FNB', title: 'Bank smarter, together.', body: 'Explore banking options designed for your stokvel.', cta: 'Explore FNB', brandColor: '#00AEEF', brandText: '#FFFFFF' },
  { brand: 'Capitec', initials: 'C', title: 'Make your savings count.', body: 'Discover savings options for your group’s goals.', cta: 'Discover more', brandColor: '#6B1E5B', brandText: '#FFFFFF' },
  { brand: 'Old Mutual', initials: 'OM', title: 'Plan for what matters.', body: 'Explore ways to help protect the people you care about.', cta: 'Learn more', brandColor: '#087A53', brandText: '#FFFFFF' },
  { brand: 'Standard Bank', initials: 'SB', title: 'Your goals. Your future.', body: 'See banking solutions for groups and communities.', cta: 'Find out more', brandColor: '#003B70', brandText: '#FFFFFF' },
];

interface AdBannerProps {
  size?: 'banner' | 'largeBanner' | 'mediumRectangle';
  style?: any;
}

export const AdBanner: React.FC<AdBannerProps> = ({ style }) => {
  const [index, setIndex] = useState(0);
  const ad = DEMO_ADS[index];

  useEffect(() => {
    const interval = setInterval(() => setIndex(current => (current + 1) % DEMO_ADS.length), 12000);
    return () => clearInterval(interval);
  }, []);

  return (
    <View style={[styles.container, style]}>
      <TouchableOpacity accessibilityRole="button" accessibilityLabel={`Illustrative ${ad.brand} advertisement: ${ad.title}`}
        style={styles.adCard} activeOpacity={0.9}
        onPress={() => console.log('[Demo ad] Banner selected:', ad.brand)}>
        <View style={styles.topLine}>
          <View style={[styles.brandMark, { backgroundColor: ad.brandColor }]}>
            <Text style={[styles.brandMarkText, { color: ad.brandText }]}>{ad.initials}</Text>
          </View>
          <View style={styles.brandInfo}>
            <Text style={styles.brandName}>{ad.brand}</Text>
            <Text style={styles.demoLabel}>ILLUSTRATIVE DEMO AD</Text>
          </View>
          <Text style={styles.adCounter}>{index + 1}/{DEMO_ADS.length}</Text>
        </View>
        <View style={styles.messageRow}>
          <View style={styles.copy}>
            <Text style={styles.adTitle} numberOfLines={1}>{ad.title}</Text>
            <Text style={styles.adBody} numberOfLines={2}>{ad.body}</Text>
          </View>
          <View style={[styles.cta, { backgroundColor: ad.brandColor }]}>
            <Text style={styles.ctaText}>{ad.cta}</Text>
          </View>
        </View>
      </TouchableOpacity>
    </View>
  );
};

export const useInterstitialAd = () => {
  const [isLoaded, setIsLoaded] = useState(true);
  const showInterstitial = async (): Promise<boolean> => { console.log('[Mock] Interstitial ad would show here'); return true; };
  const loadInterstitial = async () => setIsLoaded(true);
  return { isLoaded, showInterstitial, loadInterstitial };
};

export const useRewardedAd = (onReward?: (amount: number, type: string) => void) => {
  const [isLoaded, setIsLoaded] = useState(true);
  const showRewardedAd = async (): Promise<boolean> => { console.log('[Mock] Rewarded ad would show here - granting mock reward'); onReward?.(10, 'coins'); return true; };
  const loadRewardedAd = async () => setIsLoaded(true);
  return { isLoaded, showRewardedAd, loadRewardedAd };
};

const styles = StyleSheet.create({
  container: { width: '100%', paddingHorizontal: 16, paddingVertical: 8 },
  adCard: { width: '100%', maxWidth: 420, alignSelf: 'center', backgroundColor: Colors.white, borderRadius: 12, borderWidth: 1, borderColor: Colors.cardBorder, padding: 12 },
  topLine: { flexDirection: 'row', alignItems: 'center', marginBottom: 10 },
  brandMark: { width: 42, height: 32, borderRadius: 6, alignItems: 'center', justifyContent: 'center' },
  brandMarkText: { fontSize: 12, fontWeight: '900', letterSpacing: -0.4 },
  brandInfo: { flex: 1, marginLeft: 9 },
  brandName: { color: Colors.textPrimary, fontSize: 12, fontWeight: '800' },
  demoLabel: { color: Colors.textMuted, fontSize: 8, fontWeight: '700', letterSpacing: 0.7, marginTop: 2 },
  adCounter: { color: Colors.textMuted, fontSize: 10 },
  messageRow: { flexDirection: 'row', alignItems: 'center' },
  copy: { flex: 1, paddingRight: 8 },
  adTitle: { color: Colors.textPrimary, fontSize: 14, fontWeight: '800', marginBottom: 3 },
  adBody: { color: Colors.textSecondary, fontSize: 11, lineHeight: 15 },
  cta: { paddingHorizontal: 10, paddingVertical: 8, borderRadius: 6 },
  ctaText: { color: '#FFFFFF', fontSize: 10, fontWeight: '800' },
});

export default AdBanner;
