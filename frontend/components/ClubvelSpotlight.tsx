import React, { useEffect, useState } from 'react';
import {
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  Modal,
  StatusBar,
  FlatList,
  Dimensions,
  ListRenderItemInfo,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { VideoView, useVideoPlayer } from 'expo-video';
import { spotlightFeedCampaigns, type CampaignPlacement, type SpotlightFeedCampaign } from '../services/adCampaigns';

const { height: SCREEN_HEIGHT } = Dimensions.get('window');
const FEED_HEADER_HEIGHT = 58;
const FEED_PAGE_HEIGHT = SCREEN_HEIGHT - FEED_HEADER_HEIGHT;

type SpotlightVideoProps = {
  source: string | number;
  isActive: boolean;
  muted: boolean;
};

function SpotlightVideo({ source, isActive, muted }: SpotlightVideoProps) {
  const player = useVideoPlayer(source, videoPlayer => {
    videoPlayer.loop = true;
    videoPlayer.muted = muted;
  });

  useEffect(() => {
    player.muted = muted;
  }, [player, muted]);

  useEffect(() => {
    if (isActive) {
      player.play();
    } else {
      player.pause();
    }

    return () => {
      player.pause();
    };
  }, [player, isActive]);

  return (
    <VideoView
      player={player}
      style={styles.video}
      contentFit="cover"
      nativeControls={false}
      playsInline
    />
  );
}

export default function ClubvelSpotlight({
  placement = 'member_home',
}: {
  placement?: CampaignPlacement;
}) {
  const [showFeed, setShowFeed] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const [muted, setMuted] = useState(true);
  const spotlightItems = spotlightFeedCampaigns.filter(item =>
    item.placements.includes(placement)
  );

  const renderItem = ({ item, index }: ListRenderItemInfo<SpotlightFeedCampaign>) => (
    <View style={[styles.feedPage, { height: FEED_PAGE_HEIGHT }]}>
      <View style={[styles.creative, { backgroundColor: item.backgroundColor }]}>
        {item.videoSource !== undefined && item.videoSource !== null ? (
          <SpotlightVideo
            source={item.videoSource}
            isActive={showFeed && index === activeIndex}
            muted={muted}
          />
        ) : (
          <>
            <View style={styles.demoMark}>
              <Ionicons name="play" size={34} color="#FFFFFF" />
            </View>
            <Text style={styles.videoUnavailable}>{item.label}</Text>
          </>
        )}
        <Text style={styles.advertiser}>{item.advertiser}</Text>
        <Text style={styles.eyebrow}>{item.eyebrow}</Text>
        <Text style={styles.headline}>{item.headline}</Text>
        <Text style={styles.description}>{item.description}</Text>
        <Text style={styles.demoNotice}>{item.disclaimer}</Text>
      </View>

      <View style={styles.feedBottom}>
        <View style={styles.feedMeta}>
          <View style={styles.sponsoredPill}>
            <Text style={styles.sponsoredText}>{item.status === 'demo' ? 'SPONSORED · DEMO' : 'SPONSORED'}</Text>
          </View>
          <Text style={styles.feedCounter}>{index + 1} / {spotlightItems.length}</Text>
        </View>
        <Text style={styles.feedTitle}>{item.headline.replace('\n', ' ')}</Text>
        <Text style={styles.feedDescription}>{item.description}</Text>
        <TouchableOpacity
          style={styles.ctaButton}
          onPress={() => setShowFeed(false)}
          accessibilityRole="button"
          accessibilityLabel="Close demo advertisement"
        >
          <Text style={styles.ctaText}>CLOSE DEMO</Text>
          <Ionicons name="arrow-forward" size={18} color="#FFFFFF" />
        </TouchableOpacity>
      </View>
    </View>
  );

  return (
    <>
      <View style={styles.card} accessibilityLabel="Clubvel Spotlight sponsored video feed">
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
          accessibilityLabel="Open Clubvel Spotlight sponsored video feed"
        >
          <View style={styles.playCircle}>
            <Ionicons name="play" size={20} color="#FFFFFF" />
          </View>
          <View style={styles.featureCopy}>
            <Text style={styles.featureTitle}>Stories, offers and opportunities</Text>
            <Text style={styles.featureSubtitle}>Explore sponsored videos on Clubvel</Text>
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
            <TouchableOpacity
              onPress={() => setMuted(value => !value)}
              accessibilityRole="button"
              accessibilityLabel={muted ? 'Unmute videos' : 'Mute videos'}
              style={styles.closeButton}
            >
              <Ionicons name={muted ? 'volume-mute' : 'volume-high'} size={22} color="#FFFFFF" />
            </TouchableOpacity>
          </View>

          {spotlightItems.length > 0 ? (
            <FlatList
              data={spotlightItems}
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
                const nextIndex = Math.round(
                  event.nativeEvent.contentOffset.y / FEED_PAGE_HEIGHT
                );
                setActiveIndex(nextIndex);
              }}
            />
          ) : (
            <View style={styles.emptyFeed}>
              <Ionicons name="videocam-outline" size={38} color="#AEB8C4" />
              <Text style={styles.emptyFeedTitle}>No sponsored stories yet</Text>
              <Text style={styles.emptyFeedDescription}>
                There are currently no campaigns available in this section. Check back soon.
              </Text>
            </View>
          )}
        </View>
      </Modal>
    </>
  );
}

const styles = StyleSheet.create({
  card: {
    margin: 0,
    paddingHorizontal: 20,
    paddingTop: 17,
    paddingBottom: 15,
    backgroundColor: '#D96540',
  },
  topRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 13,
  },
  sectionTitle: {
    color: '#E6E9DF',
    fontSize: 10,
    fontWeight: '800',
    letterSpacing: 1,
  },
  preview: {
    color: '#E6E9DF',
    fontSize: 9,
    fontWeight: '700',
    letterSpacing: 0.8,
  },
  feature: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 13,
    minHeight: 62,
  },
  playCircle: {
    width: 40,
    height: 40,
    borderRadius: 20,
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.4)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  featureCopy: {
    flex: 1,
  },
  featureTitle: {
    color: '#FFFFFF',
    fontSize: 16,
    lineHeight: 21,
    fontWeight: '500',
  },
  featureSubtitle: {
    color: '#F5DDD5',
    fontSize: 11,
    marginTop: 4,
  },
  fullScreen: {
    flex: 1,
    backgroundColor: '#10151D',
  },
  modalTopBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 14,
    paddingTop: 10,
    paddingBottom: 10,
  },
  closeButton: {
    width: 38,
    height: 38,
    alignItems: 'center',
    justifyContent: 'center',
  },
  feedHeader: {
    color: '#FFFFFF',
    fontSize: 11,
    fontWeight: '800',
    letterSpacing: 1,
  },
  feedPage: {
    paddingHorizontal: 16,
    paddingBottom: 20,
  },
  creative: {
    flex: 1,
    borderRadius: 20,
    padding: 24,
    alignItems: 'center',
    justifyContent: 'center',
  },
  video: {
    ...StyleSheet.absoluteFillObject,
    borderRadius: 20,
  },
  demoMark: {
    width: 70,
    height: 70,
    borderRadius: 35,
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.5)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  videoUnavailable: {
    color: '#FFFFFF',
    fontSize: 9,
    fontWeight: '800',
    letterSpacing: 1,
    textAlign: 'center',
    marginTop: 15,
  },
  advertiser: {
    color: '#FFFFFF',
    fontSize: 12,
    fontWeight: '800',
    letterSpacing: 1.5,
    marginTop: 25,
  },
  eyebrow: {
    color: '#F2D2C4',
    fontSize: 9,
    fontWeight: '800',
    letterSpacing: 1.2,
    textAlign: 'center',
    marginTop: 32,
  },
  headline: {
    color: '#FFFFFF',
    fontSize: 30,
    lineHeight: 38,
    fontWeight: '800',
    textAlign: 'center',
    marginTop: 14,
  },
  description: {
    color: '#F0E9E5',
    fontSize: 14,
    lineHeight: 21,
    textAlign: 'center',
    marginTop: 15,
  },
  demoNotice: {
    color: '#E8D8D1',
    fontSize: 10,
    textAlign: 'center',
    marginTop: 30,
  },
  feedBottom: {
    paddingTop: 14,
    paddingBottom: 8,
  },
  feedMeta: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  sponsoredPill: {
    borderWidth: 1,
    borderColor: '#8D969F',
    borderRadius: 5,
    paddingHorizontal: 8,
    paddingVertical: 5,
  },
  sponsoredText: {
    color: '#E5EAF0',
    fontSize: 9,
    fontWeight: '800',
    letterSpacing: 0.7,
  },
  feedCounter: {
    color: '#AEB8C4',
    fontSize: 10,
  },
  feedTitle: {
    color: '#FFFFFF',
    fontSize: 16,
    fontWeight: '700',
    marginTop: 12,
  },
  feedDescription: {
    color: '#C4CDD7',
    fontSize: 12,
    lineHeight: 18,
    marginTop: 5,
  },
  emptyFeed: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 32,
  },
  emptyFeedTitle: {
    color: '#FFFFFF',
    fontSize: 17,
    fontWeight: '700',
    textAlign: 'center',
    marginTop: 16,
  },
  emptyFeedDescription: {
    color: '#AEB8C4',
    fontSize: 13,
    lineHeight: 20,
    textAlign: 'center',
    marginTop: 8,
  },
  ctaButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    minHeight: 46,
    borderRadius: 12,
    marginTop: 14,
    backgroundColor: '#D96540',
  },
  ctaText: {
    color: '#FFFFFF',
    fontSize: 11,
    fontWeight: '800',
    letterSpacing: 0.7,
  },
});
