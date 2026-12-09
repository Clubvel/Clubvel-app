import React, {useState, useEffect, useCallback, useRef} from 'react';
import { View, Text, StyleSheet, TouchableOpacity } from 'react-native';
import { Colors } from '../constants/Colors';
import { bannerCampaigns } from '../services/adCampaigns';


interface AdBannerProps {
  size?: 'banner' | 'largeBanner' | 'mediumRectangle';
  style?: any;
  fullWidth?: boolean;
  terracotta?: boolean;
  charcoal?: boolean;
}

export const AdBanner: React.FC<AdBannerProps> = ({ size = 'banner', style, fullWidth = false, terracotta = false, charcoal = false }) => {
  const [campaignIndex, setCampaignIndex] = useState(0);
  const campaign = bannerCampaigns[campaignIndex];

  useEffect(() => {
    if (bannerCampaigns.length < 2) return;
    const interval = setInterval(() => {
      setCampaignIndex(current => (current + 1) % bannerCampaigns.length);
    }, 30000);
    return () => clearInterval(interval);
  }, []);

  const handleAdPress = () => {
    console.log('[Clubvel campaign preview]', campaign.id);
  };

  return (
    <View style={[styles.container, style]}>
      <TouchableOpacity
        style={[styles.mockAdContainer, fullWidth && styles.fullWidthAdContainer, terracotta && styles.terracottaAdContainer, charcoal && styles.charcoalAdContainer]}
        onPress={handleAdPress}
        activeOpacity={0.9}
        accessibilityRole="button"
        accessibilityLabel={`Illustrative advertisement: ${campaign.title}`}
      >
        <View style={styles.adLabelContainer}>
          <Text style={[styles.adLabel, terracotta && styles.terracottaAdLabel, charcoal && styles.charcoalAdLabel]}>Ad</Text>
          <Text style={[styles.mockLabel, terracotta && styles.terracottaText, charcoal && styles.charcoalText]}> (Demo)</Text>
        </View>
        <View style={styles.adContent}>
          <Text style={[styles.adTitle, terracotta && styles.terracottaText, charcoal && styles.charcoalText]} numberOfLines={1}>{campaign.title}</Text>
          <Text style={[styles.adBody, terracotta && styles.terracottaText, charcoal && styles.charcoalText]} numberOfLines={2}>{campaign.body}</Text>
        </View>
        <View style={[styles.ctaContainer, terracotta && styles.terracottaCta, charcoal && styles.charcoalCta]}>
          <Text style={[styles.ctaText, terracotta && styles.terracottaCtaText, charcoal && styles.charcoalCtaText]}>{campaign.ctaLabel}</Text>
        </View>
      </TouchableOpacity>
    </View>
  );
};

// Real native AdMob rewarded-ad hook.
// Client callbacks are for UI feedback only; never fulfil airtime/data here.
export const useRewardedAd = (
  token: string | null,
  userId: string | null,
  rewardKind: 'airtime' | 'data',
  onReward?: (amount: number, type: string) => void,
) => {
  const [isLoaded, setIsLoaded] = useState(false);
  const [adInstance, setAdInstance] = useState<any>(null);
  const [error, setError] = useState<string | null>(null);
  const callbackRef = useRef(onReward);
  callbackRef.current = onReward;
  const generation = useRef(0);

  const loadRewardedAd = useCallback(async () => {
    const ticket = ++generation.current;
    setIsLoaded(false);
    setAdInstance(null);
    setError(null);

    if (!token || !userId) {
      setError('Sign in to access airtime and data rewards.');
      return;
    }

    try {
      if (__DEV__) {
        throw new Error('Rewarded airtime/data is disabled in development builds.');
      }
      const { createRewardIntent } = require('../services/rewardService');
      const intent = await createRewardIntent(token, rewardKind);
      if (ticket !== generation.current) return;

      const ads = require('react-native-google-mobile-ads');
      const unitId = intent.adUnitId;

      const rewarded = ads.RewardedAd.createForAdRequest(unitId, {
        serverSideVerificationOptions: {
          userId,
          customData: intent.customData,
        },
      });

      const subscriptions = [
        rewarded.addAdEventListener(ads.RewardedAdEventType.LOADED, () => {
          if (ticket === generation.current) {
            setAdInstance({ ad: rewarded, subscriptions, ticket });
            setIsLoaded(true);
          } else {
            subscriptions.forEach((s: { remove: () => void }) => s.remove());
          }
        }),
        rewarded.addAdEventListener(ads.RewardedAdEventType.EARNED_REWARD,
          (reward: { amount: number; type: string }) => {
            // UI feedback only. Never fulfil a reward from this client callback.
            if (ticket === generation.current) callbackRef.current?.(reward.amount, reward.type);
          }),
        rewarded.addAdEventListener(ads.AdEventType.CLOSED, () => {
          subscriptions.forEach((s: { remove: () => void }) => s.remove());
          if (ticket === generation.current) {
            setIsLoaded(false);
            setAdInstance(null);
          }
        }),
        rewarded.addAdEventListener(ads.AdEventType.ERROR, () => {
          subscriptions.forEach((s: { remove: () => void }) => s.remove());
          if (ticket === generation.current) {
            setIsLoaded(false);
            setAdInstance(null);
            setError('The ad could not be loaded. Please try again.');
          }
        }),
      ];
      rewarded.load();
    } catch (e: any) {
      if (ticket === generation.current) {
        setError(e?.response?.data?.detail || e?.message || 'Unable to prepare a rewarded ad.');
      }
    }
  }, [token, userId, rewardKind]);

  useEffect(() => {
    void loadRewardedAd();
    return () => { ++generation.current; };
  }, [loadRewardedAd]);

  const showRewardedAd = useCallback(async (): Promise<boolean> => {
    if (!adInstance || !isLoaded) return false;
    try {
      setIsLoaded(false);
      await adInstance.ad.show();
      return true;
    } catch (e: any) {
      setError(e?.message || 'Unable to show the ad.');
      return false;
    }
  }, [adInstance, isLoaded]);

  return { isLoaded, error, showRewardedAd, loadRewardedAd };
};
const styles = StyleSheet.create({
  container: {
    alignItems: 'center',
    width: '100%',
    paddingHorizontal: 8,
    paddingVertical: 8,
  },
  mockAdContainer: {
    width: '100%',
    maxWidth: 400,
    backgroundColor: Colors.white,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: Colors.cardBorder,
    padding: 12,
    flexDirection: 'row',
    alignItems: 'center',
  },
  fullWidthAdContainer: { maxWidth: '100%' },
  terracottaAdContainer: { backgroundColor: '#D96540', borderColor: '#D96540' },
  terracottaAdLabel: { backgroundColor: '#FFF0E8', color: '#8C351F' },
  terracottaText: { color: '#FFFFFF' },
  terracottaCta: { backgroundColor: '#FFFFFF' },
  terracottaCtaText: { color: '#8C351F' },
  charcoalAdContainer: { backgroundColor: '#343A40', borderColor: '#343A40' },
  charcoalAdLabel: { backgroundColor: '#FFFFFF', color: '#343A40' },
  charcoalText: { color: '#FFFFFF' },
  charcoalCta: { backgroundColor: '#FFFFFF' },
  charcoalCtaText: { color: '#343A40' },
  adLabelContainer: {
    position: 'absolute',
    top: 4,
    left: 8,
    flexDirection: 'row',
  },
  adLabel: {
    fontSize: 9,
    fontWeight: '600',
    color: Colors.corporateBlue,
    textTransform: 'uppercase',
    backgroundColor: Colors.iceBlue,
    paddingHorizontal: 4,
    paddingVertical: 1,
    borderRadius: 2,
  },
  mockLabel: {
    fontSize: 9,
    color: Colors.textMuted,
  },
  adContent: {
    flex: 1,
    minWidth: 0,
    paddingTop: 12,
  },
  adTitle: {
    fontSize: 14,
    fontWeight: '600',
    color: Colors.textPrimary,
    marginBottom: 2,
  },
  adBody: {
    fontSize: 12,
    color: Colors.textSecondary,
    lineHeight: 16,
  },
  ctaContainer: {
    backgroundColor: Colors.corporateBlue,
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 4,
    marginLeft: 8,
    flexShrink: 0,
  },
  ctaText: {
    fontSize: 11,
    fontWeight: '600',
    color: Colors.white,
  },
});

export default AdBanner;

