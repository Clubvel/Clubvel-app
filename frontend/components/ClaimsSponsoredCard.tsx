import React from 'react';
import { Alert, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { claimsRetailCampaign } from '../services/adCampaigns';

export default function ClaimsSponsoredCard() {
  const campaign = claimsRetailCampaign;

  const openPreview = () => {
    Alert.alert(
      'Campaign preview',
      `${campaign.description}\n\n${campaign.disclaimer}`
    );
  };

  return (
    <View style={styles.card} accessibilityLabel="Sponsored retail campaign preview">
      <View style={styles.topRow}>
        <View style={styles.labelRow}>
          <Ionicons name="megaphone-outline" size={13} color="#343A40" />
          <Text style={styles.label}>SPONSORED</Text>
        </View>
        <Text style={styles.adLabel}>
          {campaign.status === 'demo' ? 'ADVERTISEMENT · DEMO' : 'ADVERTISEMENT'}
        </Text>
      </View>

      <View style={styles.visual}>
        <View style={styles.visualCopy}>
          <Text style={styles.visualEyebrow}>HOME &amp; LIFESTYLE</Text>
          <Text style={styles.visualTitle}>Make room for what matters.</Text>
          <Text style={styles.visualDescription}>Explore ideas for your home.</Text>
        </View>
        <View style={styles.productIcons}>
          <View style={styles.productIcon}>
            <Ionicons name="tv-outline" size={27} color="#343A40" />
          </View>
          <View style={styles.productIcon}>
            <Ionicons name="bed-outline" size={27} color="#343A40" />
          </View>
          <View style={styles.productIcon}>
            <Ionicons name="home-outline" size={27} color="#343A40" />
          </View>
        </View>
      </View>

      <Text style={styles.title}>{campaign.title}</Text>
      <Text style={styles.description}>{campaign.description}</Text>

      <View style={styles.bottomRow}>
        <Text style={styles.disclaimer}>Illustrative campaign · No live offer</Text>
        <TouchableOpacity
          style={styles.action}
          onPress={openPreview}
          accessibilityRole="button"
          accessibilityLabel={campaign.ctaLabel}
        >
          <Text style={styles.actionText}>{campaign.ctaLabel}</Text>
          <Ionicons name="arrow-forward" size={17} color="#FFFFFF" />
        </TouchableOpacity>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    margin: 0,
    paddingHorizontal: 20,
    paddingTop: 17,
    paddingBottom: 19,
    backgroundColor: '#F4EBDD',
  },
  topRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 13,
  },
  labelRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  label: {
    color: '#343A40',
    fontSize: 10,
    fontWeight: '800',
    letterSpacing: 1,
  },
  adLabel: {
    color: '#343A40',
    fontSize: 9,
    fontWeight: '700',
    letterSpacing: 0.8,
  },
  visual: {
    minHeight: 132,
    borderRadius: 13,
    padding: 15,
    backgroundColor: '#FFFFFF',
    flexDirection: 'row',
    alignItems: 'center',
    overflow: 'hidden',
  },
  visualCopy: {
    flex: 1,
    paddingRight: 8,
  },
  visualEyebrow: {
    color: '#8C5B43',
    fontSize: 9,
    fontWeight: '800',
    letterSpacing: 1,
  },
  visualTitle: {
    color: '#343A40',
    fontSize: 19,
    lineHeight: 23,
    fontWeight: '800',
    marginTop: 7,
  },
  visualDescription: {
    color: '#596168',
    fontSize: 11,
    marginTop: 6,
  },
  productIcons: {
    width: 76,
    gap: 6,
    alignItems: 'center',
  },
  productIcon: {
    width: 48,
    height: 34,
    borderRadius: 9,
    backgroundColor: '#F4EBDD',
    alignItems: 'center',
    justifyContent: 'center',
  },
  title: {
    color: '#343A40',
    fontSize: 21,
    lineHeight: 27,
    fontWeight: '600',
    marginTop: 14,
  },
  description: {
    color: '#596168',
    fontSize: 12,
    lineHeight: 17,
    marginTop: 6,
  },
  bottomRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
    marginTop: 15,
  },
  disclaimer: {
    color: '#596168',
    fontSize: 9,
    flex: 1,
  },
  action: {
    minHeight: 38,
    paddingHorizontal: 12,
    borderRadius: 20,
    backgroundColor: '#343A40',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 7,
  },
  actionText: {
    color: '#FFFFFF',
    fontSize: 11,
    fontWeight: '800',
  },
});
