import ProfilePhotoViewer from '../../components/ProfilePhotoViewer';
import ProfilePhotoFrame from '../../components/ProfilePhotoFrame';
import React, { useCallback, useRef, useState } from 'react';
import { View, Text, StyleSheet, ScrollView, TouchableOpacity, ActivityIndicator, Alert, Image, Modal, TextInput, RefreshControl } from 'react-native';
import { Colors } from '../../constants/Colors';
import { Ionicons } from '@expo/vector-icons';
import { StatusPill } from '../../components/StatusPill';
import { useAuth } from '../../contexts/AuthContext';
import { useRouter, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { AdBanner } from '../../components/AdBanner';
import ClubvelSpotlight from '../../components/ClubvelSpotlight';
import * as FileSystem from 'expo-file-system/legacy';
import * as Sharing from 'expo-sharing';
import axios from 'axios';
import { paymentRemaining, paymentSummaryRecords, paymentStateLabel, paymentMoney } from '../../services/paymentSummaryRecords';

interface Contribution {
  id: string | null;
  member_id: string;
  member_name: string;
  reference_code: string;
  amount_due: number | null;
  amount_paid: number | null;
  payment_state?: string;
  financial_warnings?: string[];
  expected_amount?: number | null;
  confirmed_amount?: number | null;
  outstanding_amount?: number | null;
  recorded_unconfirmed_amount?: number | null;
  status: string;
  contribution_status: string | null;
  proof_uploaded: boolean;
  proof_version: string | null;
  proof_review_status?: string | null;
  payment_date: string | null;
}

export default function ContributionsScreen() {
  const [photoExpanded, setPhotoExpanded] = React.useState(false);
  const { user, token } = useAuth();
  const router = useRouter();
  const params = useLocalSearchParams<{ groupId?: string; group_id?: string; id?: string }>();
  const API_URL = process.env.EXPO_PUBLIC_BACKEND_URL;
  const [loading, setLoading] = useState(true);
  const [contributions, setContributions] = useState<Contribution[]>([]);
  const [summary, setSummary] = useState({ collected: 0, outstanding: 0, total_expected: 0, collection_rate: 0 });
  const [currentMonth, setCurrentMonth] = useState(new Date().getMonth() + 1);
  const [currentYear, setCurrentYear] = useState(new Date().getFullYear());
  const [selectedProof, setSelectedProof] = useState<string | null>(null);
  const [modalVisible, setModalVisible] = useState(false);
  const [confirmingId, setConfirmingId] = useState<string | null>(null);
  const [clubs, setClubs] = useState<{ id: string; name: string }[]>([]);
  const [groupId, setGroupId] = useState<string | null>(null);
  const [showClubs, setShowClubs] = useState(false);
  const [declining, setDeclining] = useState<Contribution | null>(null);
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [loadedKey, setLoadedKey] = useState<string | null>(null);
  const context = `${groupId}:${currentMonth}:${currentYear}:${user?.id}:${token}`;
  const [paymentFilter, setPaymentFilter] = useState<{ key: string; kind: 'collected' | 'outstanding' } | null>(null);
  const activeFilter = paymentFilter?.key === context ? paymentFilter.kind : null;
  const breakdown = paymentSummaryRecords(contributions, summary);
  const filterMatches = activeFilter === 'collected' ? breakdown.collectedMatches : breakdown.outstandingMatches;
  const effectiveFilter = activeFilter && filterMatches ? activeFilter : null;
  const visibleContributions = effectiveFilter === 'collected' ? breakdown.collected : effectiveFilter === 'outstanding' ? breakdown.outstanding : contributions;
  const latestContext = useRef(context);
  latestContext.current = context;
  const request = useRef<{ key: string; sequence: number } | null>(null);
  const sequence = useRef(0);
  const clubsRequest = useRef<string | null>(null);
  const lastRequestedClub = useRef<string | undefined>(undefined);
  const clubsContext = `${user?.id}:${token}`;
  const latestClubsContext = useRef(clubsContext);
  latestClubsContext.current = clubsContext;

  const fetchClubs = useCallback(async () => {
    if (!user?.id) return;
    const key = `${user.id}:${token}`;
    if (clubsRequest.current === key) return;
    clubsRequest.current = key;
    try {
      const response = await axios.get(`${API_URL}/api/admin/clubs/${user.id}`, { headers: { Authorization: `Bearer ${token}` } });
      if (latestClubsContext.current !== key) return;
      const managed = response.data.clubs;
      setClubs(managed);
      const requestedId = params.groupId || params.group_id || params.id;
      const routeChanged = requestedId !== lastRequestedClub.current;
      lastRequestedClub.current = requestedId;
      setGroupId(previous => requestedId && routeChanged
        ? managed.find((club: { id: string }) => club.id === requestedId)?.id ?? null
        : managed.some((club: { id: string }) => club.id === previous) ? previous : managed[0]?.id ?? null);
      if (!managed.length) setLoading(false);
      if (requestedId && routeChanged && !managed.some((club: { id: string }) => club.id === requestedId)) {
        setError('This club is not available. Select an authorized club.'); setLoading(false);
      }
    } catch (err: any) {
      if (latestClubsContext.current !== key) return;
      setError(err.response?.data?.detail || 'Unable to load clubs. Please try again.');
      setLoading(false);
    } finally {
      if (clubsRequest.current === key) clubsRequest.current = null;
    }
  }, [API_URL, user?.id, token, params.groupId, params.group_id, params.id]);

  const fetchContributions = useCallback(async (force = false) => {
    if (!groupId || !user?.id) return;
    const key = `${groupId}:${currentMonth}:${currentYear}:${user.id}:${token}`;
    if (!force && request.current?.key === key) return;
    const ticket = ++sequence.current;
    request.current = { key, sequence: ticket };
    setLoading(true);
    setError(null);
    try {
      const response = await axios.get(`${API_URL}/api/treasurer/contributions/${groupId}/month/${currentMonth}/year/${currentYear}`, {
        params: { treasurer_id: user.id }, headers: { Authorization: `Bearer ${token}` }
      });
      if (sequence.current !== ticket || latestContext.current !== key) return;
      setContributions(response.data.contributions);
      setSummary(response.data.summary);
      setLoadedKey(key);
    } catch (err: any) {
      if (sequence.current === ticket && latestContext.current === key) setError(err.response?.data?.detail || 'Unable to load payments. Please try again.');
    } finally {
      if (request.current?.sequence === ticket) { request.current = null; setLoading(false); }
    }
  }, [API_URL, groupId, currentMonth, currentYear, user?.id, token]);

  useFocusEffect(useCallback(() => { void fetchClubs(); }, [fetchClubs]));
  useFocusEffect(useCallback(() => { void fetchContributions(); }, [fetchContributions]));

  const handlePreviousMonth = () => {
    if (currentMonth === 1) {
      setCurrentMonth(12);
      setCurrentYear(currentYear - 1);
    } else {
      setCurrentMonth(currentMonth - 1);
    }
    setLoading(true);
  };

  const handleNextMonth = () => {
    if (currentMonth === 12) {
      setCurrentMonth(1);
      setCurrentYear(currentYear + 1);
    } else {
      setCurrentMonth(currentMonth + 1);
    }
    setLoading(true);
  };

  const handleViewProof = async (contributionId: string) => {
    try {
      const response = await axios.get(`${API_URL}/api/contributions/${contributionId}/proof`, { params: { user_id: user?.id }, headers: { Authorization: `Bearer ${token}` } });
      const proof = response.data.proof_image;
      if (!proof) throw new Error('Proof unavailable');
      const mime = response.data.proof_mime_type || (proof.startsWith('data:application/pdf') ? 'application/pdf' : 'image/jpeg');
      if (mime !== 'application/pdf') {
        setSelectedProof(proof.startsWith('data:') ? proof : `data:${mime};base64,${proof}`);
        setModalVisible(true);
        return;
      }
      if (!await Sharing.isAvailableAsync()) { Alert.alert('Error', 'Opening PDF files is not available on this device.'); return; }
      const fileUri = FileSystem.documentDirectory + `proof_${Date.now()}.pdf`;
      await FileSystem.writeAsStringAsync(fileUri, proof.replace(/^data:[^;]+;base64,/, ''), { encoding: FileSystem.EncodingType.Base64 });
      await Sharing.shareAsync(fileUri, { mimeType: 'application/pdf', dialogTitle: 'Open Proof of Payment' });
    } catch (err: any) { Alert.alert('Error', err.response?.data?.detail || 'Failed to open proof of payment.'); }
  };

  const handleConfirmPayment = async (contribution: Contribution) => {
    if (!contribution.id || !contribution.proof_version || confirmingId) return;
    setConfirmingId(contribution.id);
    try {
      await axios.post(`${API_URL}/api/treasurer/confirm-payment`, {
        contribution_id: contribution.id, proof_version: contribution.proof_version,
        notes: 'Payment confirmed by treasurer', treasurer_id: user?.id,
      }, { headers: { Authorization: `Bearer ${token}` } });
      Alert.alert('Success', 'Payment confirmed! Member has been notified.');
      await fetchContributions(true);
    } catch (err: any) {
      Alert.alert('Error', err.response?.data?.detail || 'Failed to confirm payment');
      if (err.response?.status === 409) await fetchContributions(true);
    } finally { setConfirmingId(null); }
  };

  const handleDeclineProof = async () => {
    if (!declining?.id || !declining.proof_version || confirmingId) return;
    setConfirmingId(declining.id);
    try {
      await axios.post(`${API_URL}/api/contributions/${declining.id}/decline-proof`, {
        proof_version: declining.proof_version, reason: reason.trim() || null,
      }, { headers: { Authorization: `Bearer ${token}` } });
      setDeclining(null);
      await fetchContributions(true);
    } catch (err: any) {
      Alert.alert('Error', err.response?.data?.detail || 'Failed to decline proof');
      if (err.response?.status === 409) { setDeclining(null); await fetchContributions(true); }
    } finally { setConfirmingId(null); }
  };

  const getMonthName = (month: number) => {
    const months = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
    return months[month - 1];
  };

  return (
    <View style={styles.container}>
      <ProfilePhotoViewer visible={photoExpanded} photoUri={user?.profile_photo} displayName={user?.full_name} onClose={() => setPhotoExpanded(false)} />
      {/* Header with Month Navigation and Profile */}
      <View style={styles.header}>
        <TouchableOpacity onPress={() => user?.profile_photo ? setPhotoExpanded(true) : router.push('/(treasurer)/profile')} style={styles.profileButton}>
          <ProfilePhotoFrame size={148}>{user?.profile_photo ? (
            <Image source={{ uri: user.profile_photo }} style={styles.profileImage} resizeMode="cover" />
          ) : (
            <View style={styles.profilePlaceholder}>
              <Ionicons name="person" size={32} color={Colors.white} />
            </View>
          )}</ProfilePhotoFrame>
        </TouchableOpacity>
        <View style={styles.headerLeft}>
          <Text style={styles.headerTitle}>Payments</Text>
        </View>
      
      </View>

      <View style={styles.monthNav}>
        <TouchableOpacity onPress={handlePreviousMonth} style={styles.monthButton}>
          <Ionicons name="chevron-back" size={20} color={Colors.white} />
        </TouchableOpacity>
        <Text style={styles.monthText}>
          {getMonthName(currentMonth)} {currentYear}
        </Text>
        <TouchableOpacity onPress={handleNextMonth} style={styles.monthButton}>
          <Ionicons name="chevron-forward" size={20} color={Colors.white} />
        </TouchableOpacity>
      </View>

      <TouchableOpacity style={styles.summaryContainer} onPress={() => setShowClubs(true)}>
        <Text>{clubs.find(club => club.id === groupId)?.name || 'Select Club'}</Text>
        <Ionicons name="chevron-down" size={20} color={Colors.textPrimary} />
      </TouchableOpacity>
      {error && <View style={styles.summaryContainer}><Text>{error}</Text><TouchableOpacity onPress={() => { void fetchClubs(); void fetchContributions(); }}><Text>Retry</Text></TouchableOpacity></View>}
      {loadedKey === context && <>
      {/* Summary Totals */}
      <View style={styles.summaryContainer}>
        <TouchableOpacity style={styles.summaryCard} disabled={!breakdown.collectedMatches} accessibilityRole={breakdown.collectedMatches ? 'button' : undefined} accessibilityLabel="Show records contributing to collected" accessibilityState={{ disabled: !breakdown.collectedMatches, selected: effectiveFilter === 'collected' }} activeOpacity={0.75} onPress={() => setPaymentFilter({ key: context, kind: 'collected' })}>
          <Text style={styles.summaryLabel}>Confirmed Collected</Text>
          <Text style={[styles.summaryValue, styles.collectedValue]}>{paymentMoney(summary.collected)}</Text>
        {breakdown.collectedMatches && <Ionicons name="chevron-down" size={14} color={Colors.textSecondary} />}
        </TouchableOpacity>
        <TouchableOpacity style={styles.summaryCard} disabled={!breakdown.outstandingMatches} accessibilityRole={breakdown.outstandingMatches ? 'button' : undefined} accessibilityLabel="Show records contributing to outstanding" accessibilityState={{ disabled: !breakdown.outstandingMatches, selected: effectiveFilter === 'outstanding' }} activeOpacity={0.75} onPress={() => setPaymentFilter({ key: context, kind: 'outstanding' })}>
          <Text style={styles.summaryLabel}>Outstanding</Text>
          <Text style={[styles.summaryValue, styles.outstandingValue]}>{paymentMoney(summary.outstanding)}</Text>
        {breakdown.outstandingMatches && <Ionicons name="chevron-down" size={14} color={Colors.textSecondary} />}
        </TouchableOpacity>
        <TouchableOpacity style={styles.summaryCard} accessibilityRole="button" accessibilityLabel="Explain collection rate" activeOpacity={0.75} onPress={() => Alert.alert('Collection Rate', `Expected: ${paymentMoney(summary.total_expected)}\nConfirmed Collected: ${paymentMoney(summary.collected)}\nCollection Rate: ${summary.collection_rate == null ? 'Not available' : summary.collection_rate + '%'}\n\nCollected ÷ Expected × 100. When Expected is zero, the displayed rate is zero. Collected includes only confirmed or paid contribution amounts.`)}>
          <Text style={styles.summaryLabel}>Collection Rate</Text>
          <Text style={styles.summaryValue}>{summary.collection_rate == null ? 'Not available' : `${summary.collection_rate}%`}</Text>
        <Ionicons name="information-circle-outline" size={14} color={Colors.textSecondary} />
        </TouchableOpacity>
      </View>

      </>}
      {/* Contributions List */}
      <ScrollView style={styles.content} refreshControl={<RefreshControl refreshing={loading && loadedKey === context} onRefresh={() => void fetchContributions()} />}>
        {loading && loadedKey !== context && <ActivityIndicator size="large" color={Colors.textPrimary} />}
        {!loading && !groupId && !error && <Text>No managed clubs yet.</Text>}
        {loadedKey === context && effectiveFilter && <View style={styles.contributionCard}>
          <Text accessibilityLiveRegion="polite">Showing {effectiveFilter === 'collected' ? 'confirmed payments contributing to Confirmed Collected' : 'remaining balances contributing to Outstanding'} — {paymentMoney(summary[effectiveFilter])}</Text>
          <Text>{effectiveFilter === 'collected' ? 'Only confirmed or paid contribution amounts are included.' : 'Settled and excused records do not add an outstanding balance.'}</Text>
          <TouchableOpacity accessibilityRole="button" accessibilityLabel="Show all payment records" onPress={() => setPaymentFilter(null)}><Text style={styles.viewProofText}>Show all</Text></TouchableOpacity>
          {visibleContributions.length === 0 && <Text>No records contribute to this amount.</Text>}
        </View>}
        {(loadedKey === context ? visibleContributions : []).map((contribution) => (
          <View key={contribution.id ?? contribution.member_id} style={styles.contributionCard}>
            <View style={styles.contributionHeader}>
              <View>
                <Text style={styles.memberName}>{contribution.member_name}</Text>
                <Text style={styles.memberReference}>{contribution.reference_code}</Text>
              </View>
              <StatusPill label={paymentStateLabel(contribution.payment_state)} status={contribution.proof_review_status === 'declined' ? 'proof_declined' : contribution.status} />
            </View>

            <View style={styles.contributionAmount}>
              <Text style={styles.amountLabel}>Expected</Text>
              <Text style={styles.amountValue}>{contribution.payment_state === 'missing_record' ? 'Not recorded' : paymentMoney(contribution.expected_amount === undefined ? contribution.amount_due : contribution.expected_amount)}</Text>
            </View>

            {contribution.confirmed_amount !== undefined && <Text>Confirmed Collected: {paymentMoney(contribution.confirmed_amount)} · Outstanding: {paymentMoney(contribution.outstanding_amount)}</Text>}
            {!!contribution.recorded_unconfirmed_amount && <Text>Recorded, unconfirmed: {paymentMoney(contribution.recorded_unconfirmed_amount)}</Text>}
            {effectiveFilter && <View style={styles.contributionAmount}>
              <Text style={styles.amountLabel}>{effectiveFilter === 'collected' ? 'Recorded payment' : 'Remaining balance'}</Text>
              <Text style={styles.amountValue}>{paymentMoney(effectiveFilter === 'collected' ? contribution.amount_paid : paymentRemaining(contribution))}</Text>
            </View>}

            {!!contribution.financial_warnings?.length && <Text>Recorded payment needs checking: {contribution.financial_warnings.join(", ")}</Text>}
            {contribution.proof_uploaded && contribution.id && contribution.payment_state !== 'invalid_amount' && (
              <View style={styles.contributionActions}>
                <TouchableOpacity
                  style={styles.viewProofButton}
                  onPress={() => handleViewProof(contribution.id!)}
                >
                  <Ionicons name="eye" size={18} color={Colors.textPrimary} />
                  <Text style={styles.viewProofText}>View Proof</Text>
                </TouchableOpacity>

                {contribution.contribution_status === 'proof_uploaded' && contribution.proof_review_status !== 'declined' && contribution.proof_review_status !== 'approved' && contribution.proof_version && <>
                  <Text>Awaiting Review</Text>
                <TouchableOpacity
                  style={[styles.confirmButton, confirmingId === contribution.id && styles.confirmButtonDisabled]}
                  onPress={() => handleConfirmPayment(contribution)}
                  disabled={!!confirmingId}
                >
                  <Ionicons name="checkmark-circle" size={18} color={Colors.white} />
                  <Text style={styles.confirmButtonText}>
                    {confirmingId === contribution.id ? 'Confirming...' : 'Approve Payment'}
                  </Text>
                </TouchableOpacity>
                  <TouchableOpacity
                    style={styles.viewProofButton}
                    disabled={!!confirmingId}
                    onPress={() => { setReason(''); setDeclining(contribution); }}
                  >
                    <Text style={styles.viewProofText}>Decline Proof</Text>
                  </TouchableOpacity>
                </>}
              </View>
            )}

            {contribution.status === 'confirmed' && contribution.payment_date && (
              <View style={styles.confirmedInfo}>
                <Ionicons name="checkmark-circle" size={16} color={Colors.textPrimary} />
                <Text style={styles.confirmedText}>Confirmed on {new Date(contribution.payment_date).toLocaleDateString()}</Text>
              </View>
            )}
          </View>
        ))}
        
        {/* Ad Banner */}
        <AdBanner placement="treasurer_contributions" size="banner" />
        <ClubvelSpotlight placement="treasurer_contributions" />
      </ScrollView>

      <Modal visible={showClubs} transparent animationType="fade" onRequestClose={() => setShowClubs(false)}>
        <View style={styles.modalOverlay}><View style={[styles.modalContent, { padding: 20 }]}>
          <Text style={styles.modalTitle}>Select Club</Text>
          <ScrollView>
            {clubs.map(club => <TouchableOpacity key={club.id} style={styles.viewProofButton} onPress={() => { setGroupId(club.id); setShowClubs(false); }}><Text>{club.name}</Text></TouchableOpacity>)}
          </ScrollView>
          <TouchableOpacity onPress={() => setShowClubs(false)}><Text>Cancel</Text></TouchableOpacity>
        </View></View>
      </Modal>
      <Modal visible={!!declining} transparent animationType="fade" onRequestClose={() => setDeclining(null)}>
        <View style={styles.modalOverlay}><View style={[styles.modalContent, { padding: 20 }]}>
          <Text style={styles.modalTitle}>Decline Proof</Text>
          <TextInput value={reason} onChangeText={setReason} maxLength={200} placeholder="Reason (optional)" />
          <TouchableOpacity style={styles.confirmButton} disabled={!!confirmingId} onPress={handleDeclineProof}><Text style={styles.confirmButtonText}>Confirm Decline</Text></TouchableOpacity>
          <TouchableOpacity disabled={!!confirmingId} onPress={() => setDeclining(null)}><Text>Cancel</Text></TouchableOpacity>
        </View></View>
      </Modal>
      {/* Proof of Payment Modal */}
      <Modal
        visible={modalVisible}
        transparent={true}
        animationType="fade"
        onRequestClose={() => setModalVisible(false)}
      >
        <View style={styles.modalOverlay}>
          <View style={styles.modalContent}>
            <View style={styles.modalHeader}>
              <Text style={styles.modalTitle}>Proof of Payment</Text>
              <TouchableOpacity onPress={() => setModalVisible(false)}>
                <Ionicons name="close" size={28} color={Colors.textPrimary} />
              </TouchableOpacity>
            </View>
            {selectedProof && (
              <Image
                source={{ uri: selectedProof }}
                style={styles.proofImage}
                resizeMode="contain"
              />
            )}
          </View>
        </View>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: Colors.lightBackground,
  },
  loadingContainer: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    backgroundColor: Colors.lightBackground,
  },
  header: {
    backgroundColor: '#E4C447',
    borderBottomLeftRadius: 22,
    borderBottomRightRadius: 22,
    paddingTop: 60,
    paddingBottom: 20,
    paddingHorizontal: 24,
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 16,
  },
  headerLeft: {
    flex: 1,
  },
  headerTitle: {
    fontSize: 24,
    fontWeight: '400',
    color: '#26352D',
  },
  profileButton: {
    padding: 4,
    flexShrink: 0,
  },
  profileImage: {
    width: 148,
    height: 148,
    borderRadius: 74,
  },
  profilePlaceholder: {
    width: 148,
    height: 148,
    borderRadius: 74,
    backgroundColor: '#343A40',
    justifyContent: 'center',
    alignItems: 'center',
  },
  monthNav: {
    backgroundColor: '#D96540',
    marginTop: 16,
    marginHorizontal: 24,
    paddingHorizontal: 24,
    paddingVertical: 16,
    borderRadius: 12,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 16,
  },
  monthButton: {
    padding: 8,
  },
  monthText: {
    fontSize: 18,
    fontWeight: '600',
    color: Colors.white,
    flex: 1,
    flexShrink: 1,
    textAlign: 'center',
  },
  summaryContainer: {
    flexDirection: 'row',
    paddingHorizontal: 24,
    paddingVertical: 16,
    gap: 12,
    alignItems: 'stretch',
  },
  summaryCard: {
    flex: 1,
    backgroundColor: Colors.white,
    padding: 12,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: Colors.cardBorder,
    alignItems: 'center',
    justifyContent: 'space-between',
    minHeight: 80,
  },
  summaryLabel: {
    fontSize: 11,
    color: Colors.textSecondary,
    marginBottom: 4,
    textAlign: 'center',
    minHeight: 30,
  },
  summaryValue: {
    fontSize: 16,
    fontWeight: 'bold',
    color: Colors.textPrimary,
    textAlign: 'center',
  },
  collectedValue: {
    color: Colors.textPrimary,
  },
  outstandingValue: {
    color: Colors.textPrimary,
  },
  content: {
    flex: 1,
    paddingHorizontal: 24,
  },
  contributionCard: {
    backgroundColor: Colors.white,
    padding: 16,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: Colors.cardBorder,
    marginBottom: 12,
  },
  contributionHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
    marginBottom: 12,
  },
  memberName: {
    fontSize: 16,
    fontWeight: '600',
    color: Colors.textPrimary,
    marginBottom: 2,
  },
  memberReference: {
    fontSize: 12,
    color: Colors.textSecondary,
  },
  contributionAmount: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: 8,
    borderTopWidth: 1,
    borderTopColor: Colors.cardBorder,
    marginBottom: 12,
  },
  amountLabel: {
    fontSize: 14,
    color: Colors.textSecondary,
  },
  amountValue: {
    fontSize: 18,
    fontWeight: 'bold',
    color: Colors.textPrimary,
  },
  contributionActions: {
    flexDirection: 'column',
    gap: 8,
  },
  viewProofButton: {
    flex: 0,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingVertical: 10,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: Colors.textPrimary,
    backgroundColor: Colors.white,
  },
  viewProofText: {
    fontSize: 14,
    fontWeight: '600',
    color: Colors.textPrimary,
  },
  confirmButton: {
    flex: 0,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingVertical: 10,
    borderRadius: 8,
    backgroundColor: Colors.textPrimary,
  },
  confirmButtonDisabled: {
    opacity: 0.6,
  },
  confirmButtonText: {
    fontSize: 14,
    fontWeight: '600',
    color: Colors.white,
  },
  confirmedInfo: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: '#F3F4F6',
    padding: 8,
    borderRadius: 8,
  },
  confirmedText: {
    fontSize: 12,
    color: Colors.textPrimary,
    fontWeight: '600',
  },
  modalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(0, 0, 0, 0.8)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: 20,
  },
  modalContent: {
    backgroundColor: Colors.white,
    borderRadius: 16,
    width: '100%',
    maxHeight: '80%',
  },
  modalHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    padding: 20,
    borderBottomWidth: 1,
    borderBottomColor: Colors.cardBorder,
  },
  modalTitle: {
    fontSize: 18,
    fontWeight: 'bold',
    color: Colors.textPrimary,
  },
  proofImage: {
    width: '100%',
    height: 400,
    borderBottomLeftRadius: 16,
    borderBottomRightRadius: 16,
  },
});
