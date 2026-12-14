import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  Image,
  Linking,
  LayoutChangeEvent,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { VideoView, useVideoPlayer } from 'expo-video';
import axios from 'axios';
import { useAuth } from '../contexts/AuthContext';
import { recordAdEvent } from '../services/adTracking';

const API_URL = process.env.EXPO_PUBLIC_BACKEND_URL;

type SpotlightItem = {
  id: string;
  headline: string;
  body: string;
  creative_type?: 'image' | 'text' | 'video';
  creative_url?: string | null;
  advertiser_name?: string;
  logo_url?: string | null;
  placement: string;
  cta_label?: string | null;
  cta_url?: string | null;
  is_sample?: boolean;
  brand_color?: string | null;
  accent_color?: string | null;
};

type ItemLayout = {
  y: number;
  height: number;
};

type SpotlightProps = {
  placement?: string;
  scrollY?: number;
  viewportHeight?: number;
};

const isHttps = (value?: string | null): value is string =>
  !!value && /^https:\/\//i.test(value);

const readableOn = (hex: string) => {
  const h = hex.replace('#', '');
  if (!/^[0-9a-fA-F]{6}$/.test(h)) return '#FFFFFF';
  const r = parseInt(h.slice(0, 2), 16);
  const g = parseInt(h.slice(2, 4), 16);
  const b = parseInt(h.slice(4, 6), 16);
  return 0.299 * r + 0.587 * g + 0.114 * b > 150 ? '#10151D' : '#FFFFFF';
};

function SpotlightVideo({ uri, visible }: { uri: string; visible: boolean }) {
  const player = useVideoPlayer(uri, (instance) => {
    instance.loop = true;
    instance.muted = true;
    instance.pause();
  });

  useEffect(() => {
    if (visible) {
      player.play();
    } else {
      player.pause();
    }

    return () => {
      player.pause();
    };
  }, [player, visible]);

  return (
    <VideoView
      player={player}
      style={styles.video}
      contentFit="cover"
      nativeControls={false}
      allowsFullscreen={false}
    />
  );
}

export default function ClubvelSpotlight({
  placement = 'member_home',
  scrollY = 0,
  viewportHeight = 0,
}: SpotlightProps) {
  const { token } = useAuth();
  const [items, setItems] = useState<SpotlightItem[]>([]);
  const [spotlightTop, setSpotlightTop] = useState(0);
  const [itemLayouts, setItemLayouts] = useState<Record<string, ItemLayout>>({});
  const seen = useRef<Set<string>>(new Set());

  useEffect(() => {
    let alive = true;

    (async () => {
      if (!token || !API_URL) {
        setItems([]);
        return;
      }

      try {
        const response = await axios.get(`${API_URL}/api/advertising/spotlight`, {
          params: { placement, limit: 5 },
          headers: { Authorization: `Bearer ${token}` },
          timeout: 12000,
        });

        if (alive) {
          setItems(
            ((response.data?.items ?? []) as SpotlightItem[])
              .filter(item => item.placement === placement)
          );
        }
      } catch (error: any) {
        if (alive) setItems([]);
        console.warn(
          '[Spotlight] Could not load:',
          error.response?.data?.detail || error.message
        );
      }
    })();

    return () => {
      alive = false;
    };
  }, [placement, token]);

  const visibleItems = useMemo(() => {
    if (viewportHeight <= 0) return new Set<string>();

    const visible = new Set<string>();
    const viewportTop = scrollY;
    const viewportBottom = scrollY + viewportHeight;

    items.forEach(item => {
      const layout = itemLayouts[item.id];
      if (!layout) return;

      const top = spotlightTop + layout.y;
      const bottom = top + layout.height;
      const visiblePixels = Math.max(
        0,
        Math.min(bottom, viewportBottom) - Math.max(top, viewportTop)
      );

      if (visiblePixels >= Math.min(layout.height * 0.25, 120)) {
        visible.add(item.id);
      }
    });

    return visible;
  }, [items, itemLayouts, spotlightTop, scrollY, viewportHeight]);

  useEffect(() => {
    items.forEach(item => {
      if (!visibleItems.has(item.id) || seen.current.has(item.id)) return;

      seen.current.add(item.id);
      void recordAdEvent(token, item.id, placement, 'impression');
    });
  }, [items, visibleItems, token, placement]);

  const onSpotlightLayout = (event: LayoutChangeEvent) => {
    setSpotlightTop(event.nativeEvent.layout.y);
  };

  const updateItemLayout = (id: string, event: LayoutChangeEvent) => {
    const { y, height } = event.nativeEvent.layout;

    setItemLayouts(previous => {
      const current = previous[id];
      if (current && current.y === y && current.height === height) {
        return previous;
      }
      return { ...previous, [id]: { y, height } };
    });
  };

  const openCta = async (item: SpotlightItem) => {
    if (!isHttps(item.cta_url)) return;

    void recordAdEvent(token, item.id, placement, 'click');

    try {
      await Linking.openURL(item.cta_url);
    } catch (error) {
      console.warn('[Spotlight] Could not open CTA:', error);
    }
  };

  if (items.length === 0) return null;

  return (
    <View style={styles.wrap} onLayout={onSpotlightLayout}>
      <View style={styles.sectionHeading}>
        <View style={styles.headingIcon}>
          <Ionicons name="sparkles" size={19} color="#26352D" />
        </View>
        <View style={styles.headingCopy}>
          <Text style={styles.sectionTitle}>Clubvel Spotlight</Text>
          <Text style={styles.sectionSubtitle}>Offers and stories from our partners</Text>
        </View>
      </View>

      {items.map(item => {
        const brand = item.brand_color || '#26352D';
        const accent = item.accent_color || '#E4C447';
        const advertiser = item.advertiser_name || 'Sponsored';
        const creativeUrl = isHttps(item.creative_url) ? item.creative_url : null;
        const logoUrl = isHttps(item.logo_url) ? item.logo_url : null;
        const isVisible = visibleItems.has(item.id);

        return (
          <View
            key={item.id}
            style={styles.itemWrap}
            onLayout={event => updateItemLayout(item.id, event)}
          >
            <View style={styles.card}>
              <View style={styles.adHeader}>
                {logoUrl ? (
                  <Image
                    source={{ uri: logoUrl }}
                    style={styles.logo}
                    resizeMode="contain"
                  />
                ) : (
                  <View style={[styles.avatar, { backgroundColor: brand }]}>
                    <Text style={[styles.avatarText, { color: readableOn(brand) }]}>
                      {advertiser.charAt(0).toUpperCase()}
                    </Text>
                  </View>
                )}

                <View style={styles.advertiserCopy}>
                  <Text style={styles.advertiserName} numberOfLines={1}>
                    {advertiser}
                  </Text>
                  <Text style={styles.sponsoredLabel}>
                    Sponsored{item.is_sample ? ' · Demo sample' : ''}
                  </Text>
                </View>
                <Ionicons name="ellipsis-horizontal" size={20} color="#89919A" />
              </View>

              {item.creative_type === 'image' && creativeUrl ? (
                <Image
                  source={{ uri: creativeUrl }}
                  style={styles.imageCreative}
                  resizeMode="cover"
                />
              ) : item.creative_type === 'video' && creativeUrl ? (
                <SpotlightVideo uri={creativeUrl} visible={isVisible} />
              ) : (
                <View style={[styles.textCreative, { backgroundColor: brand }]}>
                  <View style={[styles.decorativeDot, { backgroundColor: accent }]} />
                  <Text style={[styles.brandKicker, { color: accent }]}>
                    {advertiser.toUpperCase()}
                  </Text>
                  <Text style={styles.headline}>{item.headline}</Text>
                  {!!item.body && <Text style={styles.body}>{item.body}</Text>}
                </View>
              )}

              {((item.creative_type === 'image' && creativeUrl) ||
                (item.creative_type === 'video' && creativeUrl)) && (
                <View style={styles.copyBlock}>
                  <Text style={styles.headlineOnWhite}>{item.headline}</Text>
                  {!!item.body && <Text style={styles.bodyOnWhite}>{item.body}</Text>}
                </View>
              )}

              {isHttps(item.cta_url) && (
                <View style={styles.ctaRow}>
                  <TouchableOpacity
                    activeOpacity={0.85}
                    onPress={() => void openCta(item)}
                    accessibilityRole="button"
                    accessibilityLabel={`${item.cta_label || 'Learn more'} from ${advertiser}`}
                    style={[styles.ctaButton, { backgroundColor: accent }]}
                  >
                    <Text style={[styles.ctaText, { color: readableOn(accent) }]}>
                      {item.cta_label || 'Learn more'}
                    </Text>
                    <Ionicons
                      name="arrow-forward"
                      size={18}
                      color={readableOn(accent)}
                    />
                  </TouchableOpacity>
                </View>
              )}
            </View>

            {item.is_sample && (
              <Text style={styles.disclaimer}>
                Demo mock-up · Illustrative only; not affiliated with or endorsed by this brand.
              </Text>
            )}
          </View>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    width: '100%',
    paddingTop: 14,
    paddingBottom: 8,
  },
  sectionHeading: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 18,
    paddingBottom: 12,
  },
  headingIcon: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: '#E4C447',
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: 10,
  },
  headingCopy: {
    flex: 1,
  },
  sectionTitle: {
    fontSize: 18,
    fontWeight: '800',
    color: '#26352D',
  },
  sectionSubtitle: {
    fontSize: 12,
    color: '#737B83',
    marginTop: 2,
  },
  itemWrap: {
    paddingHorizontal: 14,
    marginBottom: 16,
  },
  card: {
    backgroundColor: '#FFFFFF',
    borderRadius: 16,
    overflow: 'hidden',
    borderWidth: 1,
    borderColor: '#E3E6EA',
  },
  adHeader: {
    minHeight: 64,
    paddingHorizontal: 14,
    paddingVertical: 10,
    flexDirection: 'row',
    alignItems: 'center',
  },
  avatar: {
    width: 42,
    height: 42,
    borderRadius: 21,
    alignItems: 'center',
    justifyContent: 'center',
  },
  avatarText: {
    fontSize: 19,
    fontWeight: '800',
  },
  logo: {
    width: 46,
    height: 42,
  },
  advertiserCopy: {
    flex: 1,
    marginLeft: 11,
  },
  advertiserName: {
    color: '#26352D',
    fontSize: 14,
    fontWeight: '800',
  },
  sponsoredLabel: {
    color: '#858D96',
    fontSize: 11,
    marginTop: 2,
  },
  textCreative: {
    minHeight: 230,
    paddingHorizontal: 22,
    paddingVertical: 24,
    justifyContent: 'flex-end',
    overflow: 'hidden',
  },
  decorativeDot: {
    position: 'absolute',
    top: 24,
    right: 24,
    width: 54,
    height: 54,
    borderRadius: 27,
    opacity: 0.9,
  },
  brandKicker: {
    fontSize: 11,
    fontWeight: '800',
    letterSpacing: 1.3,
    marginBottom: 10,
  },
  headline: {
    color: '#FFFFFF',
    fontSize: 28,
    lineHeight: 34,
    fontWeight: '800',
  },
  body: {
    color: 'rgba(255,255,255,0.9)',
    fontSize: 15,
    lineHeight: 22,
    marginTop: 10,
  },
  imageCreative: {
    width: '100%',
    aspectRatio: 16 / 9,
    backgroundColor: '#F0F1F2',
  },
  video: {
    width: '100%',
    aspectRatio: 16 / 9,
    backgroundColor: '#10151D',
  },
  copyBlock: {
    paddingHorizontal: 16,
    paddingTop: 14,
    paddingBottom: 8,
  },
  headlineOnWhite: {
    color: '#26352D',
    fontSize: 20,
    lineHeight: 26,
    fontWeight: '800',
  },
  bodyOnWhite: {
    color: '#59616A',
    fontSize: 14,
    lineHeight: 21,
    marginTop: 7,
  },
  ctaRow: {
    paddingHorizontal: 16,
    paddingTop: 10,
    paddingBottom: 16,
  },
  ctaButton: {
    minHeight: 48,
    borderRadius: 10,
    paddingHorizontal: 16,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  ctaText: {
    fontSize: 15,
    fontWeight: '800',
  },
  disclaimer: {
    fontSize: 10,
    lineHeight: 15,
    color: '#858D96',
    marginTop: 6,
    paddingHorizontal: 4,
  },
});
