import React, { useEffect, useState } from 'react';
import { View, Text, StyleSheet, TouchableOpacity } from 'react-native';
import { Colors } from '../constants/Colors';

type SpotlightCampaign = {
  brand: string;
  monogram: string;
  eyebrow: string;
  headline: string;
  body: string;
  cta: string;
  brandColor: string;
  accent: string;
};

const CAMPAIGNS: SpotlightCampaign[] = [
  { brand: 'Discovery', monogram: 'D', eyebrow: 'FINANCIAL WELLNESS', headline: 'A healthier relationship with money starts here.', body: 'Explore tools and ideas that can help you plan confidently for tomorrow.', cta: 'Explore the campaign', brandColor: '#123B75', accent: '#00AEEF' },
  { brand: 'Old Mutual', monogram: 'OM', eyebrow: 'PROTECT WHAT MATTERS', headline: 'Bring your people closer to peace of mind.', body: 'Discover protection options and practical guidance for the whole family.', cta: 'Discover more', brandColor: '#087A53', accent: '#D7B44A' },
  { brand: 'Capitec', monogram: 'C', eyebrow: 'SAVINGS GOALS', headline: 'Small steps can move a group forward.', body: 'Find ideas to help your stokvel make progress towards its savings goals.', cta: 'See how it works', brandColor: '#6B1E5B', accent: '#E4C447' },
];

export default function ClubvelSpotlight() {
  const [index, setIndex] = useState(0);
  const campaign = CAMPAIGNS[index];

  useEffect(() => {
    const interval = setInterval(() => setIndex(current => (current + 1) % CAMPAIGNS.length), 18000);
    return () => clearInterval(interval);
  }, []);

  return (
    <View style={styles.wrapper}>
      <View style={styles.headingRow}>
        <Text style={styles.sectionTitle}>Clubvel Spotlight</Text>
        <Text style={styles.sponsored}>SPONSORED</Text>
      </View>
      <TouchableOpacity accessibilityRole="button" accessibilityLabel={`Illustrative ${campaign.brand} Spotlight campaign: ${campaign.headline}`}
        activeOpacity={0.92} style={[styles.card, { backgroundColor: campaign.brandColor }]}
        onPress={() => console.log('[Demo ad] Spotlight selected:', campaign.brand)}>
        <View style={styles.topRow}>
          <View style={[styles.brandMark, { borderColor: campaign.accent }]}>
            <Text style={styles.brandMonogram}>{campaign.monogram}</Text>
          </View>
          <View style={styles.brandCopy}>
            <Text style={styles.brandName}>{campaign.brand}</Text>
            <Text style={styles.eyebrow}>{campaign.eyebrow}</Text>
          </View>
          <Text style={styles.demo}>DEMO</Text>
        </View>
        <View style={[styles.artPanel, { borderColor: campaign.accent }]}>
          <View style={[styles.artCircle, { backgroundColor: campaign.accent }]} />
          <View style={styles.artCopy}>
            <Text style={styles.headline}>{campaign.headline}</Text>
            <Text style={styles.body}>{campaign.body}</Text>
          </View>
        </View>
        <View style={styles.bottomRow}>
          <Text style={styles.disclaimer}>Illustrative campaign · No partnership implied</Text>
          <View style={[styles.cta, { backgroundColor: campaign.accent }]}>
            <Text style={styles.ctaText}>{campaign.cta}</Text>
          </View>
        </View>
        <View style={styles.pagination}>
          {CAMPAIGNS.map((item, i) => <View key={item.brand} style={[styles.dot, i === index && styles.activeDot]} />)}
        </View>
      </TouchableOpacity>
    </View>
  );
}

const styles = StyleSheet.create({
  wrapper: { paddingHorizontal: 16, paddingTop: 12, paddingBottom: 18 },
  headingRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 9 },
  sectionTitle: { color: Colors.textPrimary, fontSize: 16, fontWeight: '800' },
  sponsored: { color: Colors.textMuted, fontSize: 9, fontWeight: '800', letterSpacing: 1 },
  card: { width: '100%', maxWidth: 440, alignSelf: 'center', borderRadius: 16, padding: 14, overflow: 'hidden' },
  topRow: { flexDirection: 'row', alignItems: 'center', marginBottom: 12 },
  brandMark: { width: 40, height: 40, borderRadius: 12, borderWidth: 1.5, alignItems: 'center', justifyContent: 'center' },
  brandMonogram: { color: '#FFFFFF', fontSize: 18, fontWeight: '900' },
  brandCopy: { flex: 1, marginLeft: 10 },
  brandName: { color: '#FFFFFF', fontSize: 14, fontWeight: '900' },
  eyebrow: { color: '#FFFFFF', opacity: 0.78, fontSize: 9, fontWeight: '800', letterSpacing: 1.1, marginTop: 3 },
  demo: { color: '#FFFFFF', opacity: 0.72, fontSize: 9, fontWeight: '800', letterSpacing: 1 },
  artPanel: { minHeight: 150, borderWidth: 1, borderRadius: 12, padding: 15, flexDirection: 'row', alignItems: 'center', overflow: 'hidden', backgroundColor: 'rgba(255,255,255,0.08)' },
  artCircle: { width: 112, height: 112, borderRadius: 56, opacity: 0.92, marginLeft: -48, marginRight: 12 },
  artCopy: { flex: 1 },
  headline: { color: '#FFFFFF', fontSize: 19, lineHeight: 24, fontWeight: '900' },
  body: { color: '#FFFFFF', opacity: 0.88, fontSize: 11, lineHeight: 16, marginTop: 7 },
  bottomRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: 12 },
  disclaimer: { color: '#FFFFFF', opacity: 0.72, fontSize: 8, flex: 1, paddingRight: 8 },
  cta: { paddingHorizontal: 12, paddingVertical: 9, borderRadius: 7 },
  ctaText: { color: '#222222', fontSize: 10, fontWeight: '900' },
  pagination: { flexDirection: 'row', justifyContent: 'center', gap: 5, marginTop: 12 },
  dot: { width: 5, height: 5, borderRadius: 3, backgroundColor: '#FFFFFF', opacity: 0.35 },
  activeDot: { width: 17, opacity: 1 },
});
