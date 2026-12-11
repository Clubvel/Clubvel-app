import axios from 'axios';

const API_URL = process.env.EXPO_PUBLIC_BACKEND_URL;

const makeEventId = () =>
  `ad-${Date.now()}-${Math.random().toString(36).slice(2, 14)}`;

export async function recordAdEvent(
  token: string | null,
  campaignId: string,
  placement: string,
  eventType: 'impression' | 'click',
): Promise<void> {
  if (!token || !API_URL) return;
  const eventId = makeEventId();
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      await axios.post(
        `${API_URL}/api/advertising/events`,
        { campaign_id: campaignId, event_id: eventId, event_type: eventType, placement },
        { headers: { Authorization: `Bearer ${token}` }, timeout: 10000 },
      );
      return;
    } catch (error: any) {
      const status = error.response?.status;
      if (attempt === 0 && (!status || status >= 500)) {
        await new Promise(resolve => setTimeout(resolve, 500));
        continue;
      }
      // 429 (frequency cap) and 4xx are expected and ignored.
      return;
    }
  }
}
