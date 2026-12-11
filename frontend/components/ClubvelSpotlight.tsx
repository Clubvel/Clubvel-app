import React, { useEffect, useRef, useState } from 'react';
import {
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  Modal,
  StatusBar,
  FlatList,
  Dimensions,
  Image,
  Linking,
  ListRenderItemInfo,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import axios from 'axios';
import { useAuth } from '../contexts/AuthContext';
import { recordAdEvent } from '../services/adTracking';

const API_URL = process.env.EXPO_PUBLIC_BACKEND_URL;
const { height: SCREEN_HEIGHT } = Dimensions.get('window');
const FEED_HEADER_HEIGHT = 58;
const FEED_PAGE_HEIGHT = SCREEN_HEIGHT - FEED_HEADER_HEIGHT;
const BACKGROUNDS = ['#D96540', '#343A40', '#2F5D62', '#6B4E71'];

type SpotlightItem = {
  id: string;
  headline: string;
  body: string;
  creative_type: 'image' | 'text';
  creative_url?: string | null;
  advertiser_name?: string;
  placement: string;
  cta_label?: string | null;
  cta_url?: string | null;
  is_sample?: boolean;
};

const isHttps = (value?: string | null): value is string =>
  !!value && /^https:\/\//i.test(value);

export default function ClubvelSpotlight({
  placement = 'member_home',
}: {
  placement?: string;
}) {
  const { token } = useAuth();
  const [items, setItems] = useState<SpotlightItem[]>([]);
  const [showFeed, setShowFeed] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const seen = useRef<Set<string>>(new Set());

  useEffect(() => {
    let active = true;
    const load = async () => {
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
        if (active) {
          const list = (response.data?.items ?? []) as SpotlightItem[];
          setItems(list.filter(i => i.placement === placement));
        }
      } catch (error: any) {
        if (active) setItems([]);
        console.warn(
          '[Spotlight] Could not load:',
          error.response?.data?.detail || error.message,
        );
      }
    };
    void load();
    return () => {
      active = false;
    };
  }, [placement, token]);

  // One impression per story each time the feed is opened.
  useEffect(() => {
    if (!showFeed) {
      seen.current = new Set();
      return;
    }
    const item = items[activeIndex];
    if (!item || seen.current.has(item.id)) return;
    seen.current.add(item.id);
    void recordAdEvent(token, item.id, placement, 'impression');
  }, [showFeed, activeIndex, items, token, placement]);

  const handleCta = async (item: SpotlightItem) => {
    void recordAdEvent(token, item.id, placement, 'click');
    if (isHttps(item.cta_url)) {
      try {
        await Linking.openURL(item.cta_url);
      } catch (error) {
        console.warn('[Spotlight] Could not open link.', error);
      }
    }
  };

  if (items.length === 0) return null;

  const renderItem = ({ item, index }: ListRenderItemInfo<SpotlightItem>) => {
    const imageUrl =
      item.creative_type === 'image' && isHttps(item.creative_url) ? item.creative_url : null;
    return (
      <View style={[styles.feedPage, { height: FEED_PAGE_HEIGHT }]}>
        <View style={[styles.creative, { backgroundColor: BACKGROUNDS[index % BACKGROUNDS.length] }]}>
          {imageUrl ? (
            <Image source={{ uri: imageUrl }} style={styles.image} resizeMode="cover" />
          ) : null}
          {item.advertiser_name ? (
            <Text style={styles.advertiser}>{item.advertiser_name.toUpperCase()}</Text>
          ) : null}
          <Text style={styles.headline}>{item.headline}</Text>
          <Text style={styles.description}>{item.body}</Text>
          {item.is_sample ? (
            <Text style={styles.demoNotice}>
              Sample advertisement. Fictional advertiser, shown for demonstration.
            </Text>
          ) : null}
        </View>

        <View style={styles.feedBottom}>
          <View style={styles.feedMeta}>
            <View style={styles.pillRow}>
              <View style={styles.sponsoredPill}>
                <Text style={styles.sponsoredText}>SPONSORED</Text>
              </View>
              {item.is_sample ? (
                <View style={[styles.sponsoredPill, styles.samplePill]}>
                  <Text style={styles.sponsoredText}>SAMPLE</Text>
                </View>
              ) : null}
            </View>
            <Text style={styles.feedCounter}>
              {index + 1} / {items.length}
            </Text>
          </View>
          {isHttps(item.cta_url) ? (
            <TouchableOpacity
              style={styles.ctaButton}
              onPress={() => void handleCta(item)}
              accessibilityRole="button"
              accessibilityLabel={`${item.cta_label || 'Learn more'}, opens advertiser website`}
            >
              <Text style={styles.ctaText}>{(item.cta_label || 'Learn more').toUpperCase()}</Text>
              <Ionicons name="arrow-forward" size={18} color="#FFFFFF" />
            </TouchableOpacity>
          ) : null}
        </View>
      </View>
    );
  };

  return (
    <>
      <View style={styles.card} accessibilityLabel="Clubvel Spotlight sponsored stories">
        <View style={styles.topRow}>
          <Text style={styles.sectionTitle}>CLUBVEL SPOTLIGHT</Text>
          <Text style={styles.preview}>SPONSORED STORIES</Text>
        </View>
        <TouchableOpacity
          style={styles.feature}
          onPress={() => {
            setActiveIndex(0);
            setShowFeed(true);
          }}
          accessibilityRole="button"
          accessibilityLabel="Open Clubvel Spotlight sponsored stories"
        >
          <View style={styles.playCircle}>
            <Ionicons name="play" size={20} color="#FFFFFF" />
          </View>
          <View style={styles.featureCopy}>
            <Text style={styles.featureTitle}>Stories, offers and opportunities</Text>
            <Text style={styles.featureSubtitle}>Explore sponsored stories on Clubvel</Text>
          </View>
          <Ionicons name="chevron-forward" size={20} color="#FFFFFF" />
        </TouchableOpacity>
      </View>

      <Modal
        visible={showFeed}
        animationType="slide"
        presentationStyle="fullScreen"
        onRequestClose={() => setShowFeed(false)}
      >
        <StatusBar barStyle="light-content" backgroundColor="#10151D" />
        <View style={styles.fullScreen}>
          <View style={styles.modalTopBar}>
            <TouchableOpacity
              onPress={() => setShowFeed(false)}
              accessibilityRole="button"
              accessibilityLabel="Close Spotlight"
              style={styles.closeButton}
            >
              <Ionicons name="close" size={28} color="#FFFFFF" />
            </TouchableOpacity>
            <Text style={styles.feedHeader}>CLUBVEL SPOTLIGHT</Text>
            <View style={styles.closeButton} />
          </View>
          <FlatList
            data={items}
            renderItem={renderItem}
            keyExtractor={item => item.id}
            pagingEnabled
            showsVerticalScrollIndicator={false}
            getItemLayout={(_, index) => ({
              length: FEED_PAGE_HEIGHT,
              offset: FEED_PAGE_HEIGHT * index,
              index,
            })}
            onMomentumScrollEnd={event => {
              const next = Math.round(event.nativeEvent.contentOffset.y / FEED_PAGE_HEIGHT);
              setActiveIndex(Math.max(0, Math.min(items.length - 1, next)));
            }}
          />
        </View>
      </Modal>
    </>
  );
}

const styles = StyleSheet.create({
  card: { margin: 0, paddingHorizontal: 20, paddingTop: 17, paddingBottom: 15, backgroundColor: '#D96540' },
  topRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 13 },
  sectionTitle: { color: '#E6E9DF', fontSize: 10, fontWeight: '800', letterSpacing: 1 },
  preview: { color: '#E6E9DF', fontSize: 9, fontWeight: '700', letterSpacing: 0.8 },
  feature: { flexDirection: 'row', alignItems: 'center', gap: 13, minHeight: 62 },
  playCircle: {
    width: 40, height: 40, borderRadius: 20, borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.4)', alignItems: 'center', justifyContent: 'center',
  },
  featureCopy: { flex: 1 },
  featureTitle: { color: '#FFFFFF', fontSize: 16, lineHeight: 21, fontWeight: '500' },
  featureSubtitle: { color: '#F5DDD5', fontSize: 11, marginTop: 4 },
  fullScreen: { flex: 1, backgroundColor: '#10151D' },
  modalTopBar: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    paddingHorizontal: 14, paddingTop: 10, paddingBottom: 10,
  },
  closeButton: { width: 38, height: 38, alignItems: 'center', justifyContent: 'center' },
  feedHeader: { color: '#FFFFFF', fontSize: 11, fontWeight: '800', letterSpacing: 1 },
  feedPage: { paddingHorizontal: 16, paddingBottom: 20 },
  creative: { flex: 1, borderRadius: 20, padding: 24, alignItems: 'center', justifyContent: 'center', overflow: 'hidden' },
  image: { ...StyleSheet.absoluteFillObject, opacity: 0.35 },
  advertiser: { color: '#FFFFFF', fontSize: 12, fontWeight: '800', letterSpacing: 1.5 },
  headline: { color: '#FFFFFF', fontSize: 30, lineHeight: 38, fontWeight: '800', textAlign: 'center', marginTop: 24 },
  description: { color: '#F0E9E5', fontSize: 15, lineHeight: 22, textAlign: 'center', marginTop: 15 },
  demoNotice: { color: '#E8D8D1', fontSize: 10, textAlign: 'center', marginTop: 30 },
  feedBottom: { paddingTop: 14, paddingBottom: 8 },
  feedMeta: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  pillRow: { flexDirection: 'row', gap: 6 },
  sponsoredPill: { borderWidth: 1, borderColor: '#8D969F', borderRadius: 5, paddingHorizontal: 8, paddingVertical: 5 },
  samplePill: { borderColor: '#F2D2C4' },
  sponsoredText: { color: '#E5EAF0', fontSize: 9, fontWeight: '800', letterSpacing: 0.7 },
  feedCounter: { color: '#AEB8C4', fontSize: 10 },
  ctaButton: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8,
    minHeight: 46, borderRadius: 12, marginTop: 14, backgroundColor: '#D96540',
  },
  ctaText: { color: '#FFFFFF', fontSize: 11, fontWeight: '800', letterSpacing: 0.7 },
});
