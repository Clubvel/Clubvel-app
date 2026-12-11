import ClubMemberDirectory from '../../../components/ClubMemberDirectory';
import ClubvelSpotlight from '../../../components/ClubvelSpotlight';
import { AdBanner } from '../../../components/AdBanner';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { paymentStateLabel, paymentMoney } from '../../../services/paymentSummaryRecords';
import React, { useCallback, useRef, useState } from 'react';
import { View, Text, StyleSheet, ScrollView, TouchableOpacity, ActivityIndicator, Image, Alert, Platform, BackHandler, Modal } from 'react-native';
import { useLocalSearchParams, useRouter, useFocusEffect } from 'expo-router';
import { useAuth } from '../../../contexts/AuthContext';
import { StatusPill } from '../../../components/StatusPill';
import { Colors } from '../../../constants/Colors';
import ProfilePhotoFrame from '../../../components/ProfilePhotoFrame';
import { Ionicons } from '@expo/vector-icons';
import * as DocumentPicker from 'expo-document-picker';
import * as ImagePicker from 'expo-image-picker';
import * as FileSystem from 'expo-file-system/legacy';
import axios from 'axios';

interface ClubDetails {
  group: {
    id: string;
    name: string;
    group_photo?: string | null;
    created_at?: string | null;
    type: string;
    monthly_contribution: number;
    payment_due_date: number;
    bank_name: string;
    bank_account_number: string;
    bank_account_holder?: string;
  };
  membership?: { role?: string };
  current_contribution: {
    id: string;
    amount_due: number;
    status: string;
    due_date: string;
    proof_uploaded: boolean;
    payment_date: string | null;
    proof_version?: string | null;
    proof_review_status?: 'pending' | 'declined' | 'approved' | null;
    proof_decline_reason?: string | null;
    proof_delete_eligible?: boolean;
  } | null;
  contributions?: (NonNullable<ClubDetails['current_contribution']> & { contribution_id: string; amount_paid?: number; payment_state?: string; confirmed_amount?: number | null; outstanding_amount?: number | null; historical_only?: boolean; proof_eligible?: boolean; payment_reference?: string })[];
  payment_reference?: {
    reference_code: string;
    bank_name: string;
    account_number: string;
    amount: number | null;
  };
  payment_history: Array<{
    month: number;
    year: number;
    amount: number;
    contribution_id?: string;
    payment_state?: string;
    confirmed_amount?: number | null;
    outstanding_amount?: number | null;
    status: string;
    payment_date: string | null;
  }>;
}

export default function ClubDetailScreen() {
  const params = useLocalSearchParams<{ id?: string | string[]; month?: string; year?: string; contribution_id?: string; scope?: string; from?: string; section?: string }>();
  const id = Array.isArray(params.id) ? params.id[0] : params.id;
  const routeKey = JSON.stringify([id, params.month, params.year, params.contribution_id]);
  const [appliedRoute, setAppliedRoute] = useState(routeKey);
  const invalidPeriod = !!(params.month || params.year) && !(Number.isInteger(Number(params.month)) && Number(params.month) >= 1 && Number(params.month) <= 12 && Number.isInteger(Number(params.year)) && Number(params.year) >= 1 && Number(params.year) <= 9999);
  const { user, token } = useAuth();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const [today, setToday] = useState(() => new Date());
  React.useEffect(() => {
    const timer = setInterval(() => setToday(new Date()), 60_000);
    return () => clearInterval(timer);
  }, []);
  const todayLabel = today.toLocaleDateString('en-ZA', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  });
  const historyScroll = useRef<ScrollView>(null);
  const [clubData, setClubData] = useState<ClubDetails | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [uploading, setUploading] = useState(false);
  const [uploadingClubPhoto, setUploadingClubPhoto] = useState(false);
  const [deletingProof, setDeletingProof] = useState(false);

  const API_URL = process.env.EXPO_PUBLIC_BACKEND_URL;
  const [period, setPeriod] = useState(() => ({ month: Number(params.month) >= 1 && Number(params.month) <= 12 ? Number(params.month) : new Date().getMonth() + 1, year: Number(params.year) >= 1 && Number(params.year) <= 9999 ? Number(params.year) : new Date().getFullYear() }));
  const [selectedContributionId, setSelectedContributionId] = useState<string | null>(params.contribution_id || null);
  const [membersExpanded, setMembersExpanded] = useState(false);
  const [paymentsExpanded, setPaymentsExpanded] = useState(!!(params.month || params.year || params.contribution_id));
  const [historyExpanded, setHistoryExpanded] = useState(params.section === 'history');
  const [loadedContext, setLoadedContext] = useState<string | null>(null);

  const clubRequest = useRef<{ key: string; sequence: number } | null>(null);
  const clubSequence = useRef(0);
  const requestContext = `${id}:${user?.id}:${token}:${period.year}:${period.month}:${params.month || ""}:${params.year || ""}`;
  const latestContext = useRef(requestContext);
  latestContext.current = requestContext;
  const latestSelection = useRef(selectedContributionId);
  latestSelection.current = selectedContributionId;
  const screenActive = useRef(true);
  const actionTicket = useRef(0);
  const uploadPending = useRef(false);
  const actionOwner = `${requestContext}:${selectedContributionId}:${params.contribution_id || ""}`;
  const previousAction = useRef(actionOwner);
  if (previousAction.current !== actionOwner) {
    previousAction.current = actionOwner;
    ++actionTicket.current;
    uploadPending.current = false;
  }
  React.useEffect(() => { setUploading(false); setDeletingProof(false); }, [actionOwner]);
  React.useEffect(() => {
    setAppliedRoute(routeKey);
    setSelectedContributionId(params.contribution_id || null);
    if (Number(params.month) >= 1 && Number(params.month) <= 12 && Number(params.year) >= 1 && Number(params.year) <= 9999) {
      setPeriod(current => current.month === Number(params.month) && current.year === Number(params.year) ? current : { month: Number(params.month), year: Number(params.year) });
    }
  }, [id, params.month, params.year, params.contribution_id, routeKey]);

  const fetchClubDetails = useCallback(async (force = false) => {
    if (appliedRoute !== routeKey) return;
    if (invalidPeriod || !id || !user?.id || !token) { setLoading(false); setClubData(null); setError(invalidPeriod ? 'Invalid contribution period.' : 'Unable to open this club. Please sign in again.'); return; }
    const key = requestContext;
    if (!force && clubRequest.current?.key === key) return;
    const sequence = ++clubSequence.current;
    clubRequest.current = { key, sequence };

    setError(null);
    try {
      const response = await axios.get(`${API_URL}/api/member/club/${id}/user/${user?.id}`, {
        params: period, headers: { Authorization: `Bearer ${token}` }, timeout: 15000
      });
      const data = response.data;
      if (!data?.group || data.group.id !== id || typeof data.group.name !== 'string' ||
          !Array.isArray(data.payment_history) ||
          (data.current_contribution != null && (typeof data.current_contribution.amount_due !== 'number' || !Number.isFinite(data.current_contribution.amount_due))) ||
          data.payment_history.some((payment: any) => !payment || typeof payment.amount !== 'number' || !Number.isFinite(payment.amount))) {
        throw new Error('Invalid club response');
      }
      if (screenActive.current && sequence === clubSequence.current && latestContext.current === key) { setClubData(data); setLoadedContext(key); }
    } catch (error: any) {
      if (!screenActive.current || sequence !== clubSequence.current || latestContext.current !== key) return;
      setClubData(null);
      setError(error.response?.status === 403 ? 'You no longer have access to this club.' : 'Unable to load this club. Please try again.');
    } finally {
      if (clubRequest.current?.sequence === sequence) {
        clubRequest.current = null;
        setLoading(false);
      }
    }
  }, [API_URL, id, user?.id, token, period, invalidPeriod, requestContext, appliedRoute, routeKey]);

  useFocusEffect(useCallback(() => {
    screenActive.current = true;
    void fetchClubDetails();
    return () => {
      screenActive.current = false;
      ++actionTicket.current;
      uploadPending.current = false;
      setUploading(false);
      setDeletingProof(false);
    };
  }, [fetchClubDetails]));

  const matchingContributions = clubData?.contributions?.filter(row => row.contribution_id === selectedContributionId);
  const selectedContribution = selectedContributionId ? matchingContributions?.length === 1 ? matchingContributions[0] : undefined : clubData?.contributions?.length === 1 ? clubData.contributions[0] : undefined;
  const displayedClub = clubData?.contributions ? { ...clubData, current_contribution: selectedContribution ? { ...selectedContribution, id: selectedContribution.contribution_id } : null } : selectedContributionId && clubData?.current_contribution?.id !== selectedContributionId ? { ...clubData, current_contribution: null } : clubData;

  const back = () => params.scope === 'club' ? router.replace({ pathname: '/club/[id]', params: { id: id || '', month: String(period.month), year: String(period.year), contribution_id: selectedContributionId || '', from: params.from || 'member' } }) : router.back();
  useFocusEffect(useCallback(() => {
    if (params.scope !== 'club') return;
    const subscription = BackHandler?.addEventListener('hardwareBackPress', () => {
      router.replace({ pathname: '/club/[id]', params: { id: id || '', month: String(period.month), year: String(period.year), contribution_id: selectedContributionId || '', from: params.from || 'member' } });
      return true;
    });
    return () => subscription?.remove();
  }, [router, params.scope, params.from, id, period.month, period.year, selectedContributionId]));

  const handleDeleteProof = () => {
    const contribution = displayedClub?.current_contribution;
    if (!screenActive.current || latestContext.current !== requestContext || previousAction.current !== actionOwner || !contribution || !token || deletingProof) return;
    const actionContext = requestContext;
    const selection = selectedContributionId;
    const dialogTicket = actionTicket.current;
    Alert.alert('Delete Pending Proof', 'Remove this proof? Your contribution will remain unpaid.', [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Delete', style: 'destructive', onPress: async () => {
        if (!screenActive.current || latestContext.current !== actionContext || latestSelection.current !== selection || actionTicket.current !== dialogTicket || uploadPending.current) return;
        const ticket = ++actionTicket.current;
        uploadPending.current = true;
        setDeletingProof(true);
        try {
          await axios.delete(`${API_URL}/api/contributions/${contribution.id}/proof`, {
            data: { proof_version: contribution.proof_version },
            headers: { Authorization: `Bearer ${token}` }
          });
          if (screenActive.current && latestContext.current === actionContext && latestSelection.current === selection && actionTicket.current === ticket) await fetchClubDetails(true);
        } catch (error: any) {
          if (!screenActive.current || latestContext.current !== actionContext || latestSelection.current !== selection || actionTicket.current !== ticket) return;
          Alert.alert('Error', error.response?.data?.detail || 'Failed to delete pending proof');
        } finally {
          if (screenActive.current && latestContext.current === actionContext && latestSelection.current === selection && actionTicket.current === ticket) { uploadPending.current = false; setDeletingProof(false); }
        }
      } }
    ]);
  };

  const handleUploadProof = async () => {
    if (latestContext.current !== requestContext || previousAction.current !== actionOwner || !screenActive.current || !displayedClub?.current_contribution || !user?.id || !token || uploadPending.current) return;
    if (selectedContribution?.historical_only || selectedContribution?.proof_eligible === false) return;
    const owner = actionOwner;
    const ticket = ++actionTicket.current;
    const current = () => screenActive.current && previousAction.current === owner && actionTicket.current === ticket;
    const target = displayedClub.current_contribution;
    const reference = selectedContribution?.payment_reference || clubData?.payment_reference?.reference_code;
    const actor = user.id;
    const sessionToken = token;
    uploadPending.current = true;
    try {
      const result = await DocumentPicker.getDocumentAsync({ type: ['application/pdf', 'image/*'], copyToCacheDirectory: true, multiple: false });
      if (!current() || result.canceled || !result.assets[0]) return;
      const asset = result.assets[0];
      if (asset.size && asset.size > 5 * 1024 * 1024) {
        Alert.alert('File Too Large', 'Please select a proof of payment smaller than 5 MB.');
        return;
      }
      const mimeType = asset.mimeType || (asset.name?.toLowerCase().endsWith('.pdf') ? 'application/pdf' : 'image/jpeg');
      const base64 = await FileSystem.readAsStringAsync(asset.uri, { encoding: FileSystem.EncodingType.Base64 });
      if (!current()) return;
      setUploading(true);
      await axios.post(`${API_URL}/api/contributions/upload-proof`, { contribution_id: target.id, proof_image: `data:${mimeType};base64,${base64}`, proof_mime_type: mimeType, proof_file_name: asset.name || null, reference_number: reference, user_id: actor }, { headers: { Authorization: `Bearer ${sessionToken}` } });
      if (!current()) return;
      Alert.alert('Success', 'Proof of payment uploaded successfully! Your treasurer will confirm shortly.');
      await fetchClubDetails(true);
    } catch (error: any) {
      if (!current()) return;
      Alert.alert('Error', error.response?.data?.detail || 'Failed to upload proof of payment. Retry proof upload only.');
    } finally {
      if (current()) { uploadPending.current = false; setUploading(false); }
    }
  };

  if (appliedRoute !== routeKey || !clubData || clubData.group.id !== id || loadedContext !== requestContext) {
    return (
      <View style={styles.container}>
        <View style={styles.loadingContainer}>
          {loading || (clubData && loadedContext !== requestContext) ? <ActivityIndicator size="large" color={Colors.mediumGreen} /> :
            <View><Text style={styles.errorText}>{error || 'Unable to load club details'}</Text><TouchableOpacity onPress={() => void fetchClubDetails(true)}><Text style={styles.errorText}>Retry</Text></TouchableOpacity></View>}
        </View>
      </View>
    );
  }

  const changeClubPhoto = async () => {
    if (clubData?.membership?.role !== 'admin' || !token || !id || !API_URL || uploadingClubPhoto) return;

    try {
      const permission = await ImagePicker.requestMediaLibraryPermissionsAsync();
      if (!permission.granted) {
        Alert.alert('Permission required', 'Allow photo library access to choose a club photo.');
        return;
      }

      const result = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ImagePicker.MediaTypeOptions.Images,
        allowsEditing: true,
        aspect: [1, 1],
        quality: 0.3,
        base64: true,
      });

      if (result.canceled) return;

      const asset = result.assets?.[0];
      if (!asset?.base64) {
        Alert.alert('Photo unavailable', 'Please choose another image.');
        return;
      }
      if (asset.base64.length > 1_350_000) {
        Alert.alert('Photo too large', 'Please choose a smaller image.');
        return;
      }

      setUploadingClubPhoto(true);
      await axios.put(
        `${API_URL}/api/groups/photo`,
        { group_id: id, photo_data_url: `data:image/jpeg;base64,${asset.base64}` },
        { headers: { Authorization: `Bearer ${token}` }, timeout: 20000 }
      );

      await fetchClubDetails(true);
      Alert.alert('Club photo updated', 'The new photo is shared with all club members.');
    } catch (error: any) {
      Alert.alert(
        'Could not update club photo',
        error?.response?.data?.detail || error?.message || 'Please try again.'
      );
    } finally {
      setUploadingClubPhoto(false);
    }
  };

  const clubCreatedYear = (() => {
    const value = clubData?.group.created_at;
    if (!value) return null;
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? null : date.getUTCFullYear();
  })();

  const getMonthName = (month: number) => {
    const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    return months[month - 1];
  };

  return (
    <View style={styles.container}>
      <View style={[styles.clubHeader, { paddingTop: Math.max(insets.top, 16) }]}>
        <View style={styles.clubBackRow}>
          <TouchableOpacity
            onPress={back}
            style={styles.clubBackButton}
            accessibilityRole="button"
            accessibilityLabel="Go back"
          >
            <Ionicons name="arrow-back" size={28} color="#26352D" />
          </TouchableOpacity>
        </View>

        <View style={styles.clubWelcomeRow}>
          <View style={styles.clubAvatarWrap}>
            <ProfilePhotoFrame size={148}>
              {clubData.group.group_photo ? (
                <Image
                  source={{ uri: clubData.group.group_photo }}
                  style={styles.clubAvatarImage}
                  resizeMode="cover"
                />
              ) : (
                <View style={styles.clubAvatarFallback}>
                  <Ionicons name="person" size={44} color={Colors.white} />
                </View>
              )}
            </ProfilePhotoFrame>

            {clubData.membership?.role === 'admin' && (
              <TouchableOpacity
                onPress={() => void changeClubPhoto()}
                style={styles.clubPhotoAction}
                accessibilityRole="button"
                accessibilityLabel="Change club photo"
                disabled={uploadingClubPhoto}
              >
                {uploadingClubPhoto
                  ? <ActivityIndicator size="small" color={Colors.white} />
                  : <Ionicons name="camera-outline" size={19} color={Colors.white} />}
              </TouchableOpacity>
            )}
          </View>

          <View style={styles.clubGreetingBlock}>
            <Text style={styles.clubTitle}>{clubData.group.name}</Text>
          </View>
        </View>
        <View style={styles.clubHeaderDivider} />
        <View style={styles.clubSinceRow}>
          <Text style={styles.clubDateText}>{todayLabel}</Text>
          {!!clubCreatedYear && (
            <Text style={styles.clubSinceText}>Since {clubCreatedYear}</Text>
          )}
        </View>
      </View>

      <ScrollView>
        {params.scope !== 'club' && (
          <View style={styles.accordionSection}>
            <TouchableOpacity
              style={styles.accordionHeader}
              accessibilityRole="button"
              accessibilityState={{ expanded: membersExpanded }}
              onPress={() => setMembersExpanded(value => !value)}
            >
              <Text style={styles.accordionTitle}>Club Members</Text>
              <Ionicons name={membersExpanded ? "chevron-up" : "chevron-down"} size={20} color="#26352D" style={{ position: "absolute", right: 14 }} />
            </TouchableOpacity>

          </View>
        )}

        <View style={styles.accordionSection}>
          <TouchableOpacity
            style={styles.accordionHeader}
            accessibilityRole="button"
            accessibilityLabel="Toggle payments and contribution records"
            accessibilityState={{ expanded: paymentsExpanded }}
            onPress={() => setPaymentsExpanded(value => !value)}
          >
            <Text style={styles.accordionTitle}>Payments & Contribution{"\n"}Records</Text>
            <Ionicons name={paymentsExpanded ? "chevron-up" : "chevron-down"} size={20} color="#26352D" style={{ position: "absolute", right: 14 }} />
          </TouchableOpacity>
        </View>

        {/* Payment History */}
        <View style={styles.accordionSection}>
          <TouchableOpacity
            style={styles.accordionHeader}
            accessibilityRole="button"
            accessibilityState={{ expanded: historyExpanded }}
            onPress={() => setHistoryExpanded(value => !value)}
          >
            <Text style={styles.accordionTitle}>Payment History</Text>
            <Ionicons name={historyExpanded ? "chevron-up" : "chevron-down"} size={20} color="#26352D" style={{ position: "absolute", right: 14 }} />
          </TouchableOpacity>
        </View>
        <ClubvelSpotlight placement="member_club" />
        <AdBanner placement="member_club" fullWidth charcoal />
      </ScrollView>

      <Modal
        visible={membersExpanded}
        transparent
        animationType="fade"
        statusBarTranslucent
        onRequestClose={() => setMembersExpanded(false)}
      >
        <View style={styles.clubPopupOverlay}>
          <View style={styles.clubPopupCard}>
            <View style={styles.clubPopupHeader}>
              <Text style={styles.clubPopupTitle}>Club Members</Text>
              <TouchableOpacity
                style={styles.clubPopupClose}
                accessibilityRole="button"
                accessibilityLabel="Close Club Members"
                onPress={() => setMembersExpanded(false)}
              >
                <Ionicons name="close" size={22} color="#FFFFFF" />
              </TouchableOpacity>
            </View>
            <ScrollView style={styles.clubPopupScroll} contentContainerStyle={styles.clubPopupContent}>
              <ClubMemberDirectory groupId={id} hideHeading />
            </ScrollView>
          </View>
        </View>
      </Modal>

      <Modal
        visible={paymentsExpanded}
        transparent
        animationType="fade"
        statusBarTranslucent
        onRequestClose={() => setPaymentsExpanded(false)}
      >
        <View style={styles.clubPopupOverlay}>
          <View style={styles.clubPopupCard}>
            <View style={styles.clubPopupHeader}>
              <Text style={styles.clubPopupTitle}>Payments & Contribution Records</Text>
              <TouchableOpacity
                style={styles.clubPopupClose}
                accessibilityRole="button"
                accessibilityLabel="Close Payments & Contribution Records"
                onPress={() => setPaymentsExpanded(false)}
              >
                <Ionicons name="close" size={22} color="#FFFFFF" />
              </TouchableOpacity>
            </View>
            <ScrollView style={styles.clubPopupScroll} contentContainerStyle={styles.clubPopupContent}>
            <TouchableOpacity
              style={styles.openRecordsLink}
              accessibilityRole="button"
              accessibilityLabel="Open payment records"
              onPress={() => router.push({ pathname: "/(member)/proofs", params: { group_id: id, month: String(period.month), year: String(period.year), contribution_id: selectedContribution?.contribution_id || selectedContributionId || "", scope: params.scope, from: params.from } })}
            >
              <Text style={styles.openRecordsText}>Open payment records</Text>
              <Ionicons name="arrow-forward" size={16} color="#26352D" />
            </TouchableOpacity>
            <View style={[styles.cardHeader, styles.periodSelector]}>
          <TouchableOpacity accessibilityLabel="Previous contribution month" onPress={() => { const d = new Date(period.year, period.month - 2, 1); setSelectedContributionId(null); setPeriod({ year: d.getFullYear(), month: d.getMonth() + 1 }); }}><Text>‹</Text></TouchableOpacity>
          <Text>{getMonthName(period.month)} {period.year}</Text>
          <TouchableOpacity accessibilityLabel="Next contribution month" onPress={() => { const d = new Date(period.year, period.month, 1); setSelectedContributionId(null); setPeriod({ year: d.getFullYear(), month: d.getMonth() + 1 }); }}><Text>›</Text></TouchableOpacity>
        </View>
        <View style={styles.card}>{clubData.contributions?.map((row, index) => <TouchableOpacity key={row.contribution_id} accessibilityRole="button" accessibilityLabel={`Select contribution ${index + 1}`} accessibilityState={{ selected: row.contribution_id === selectedContributionId }} style={[styles.recordRow, row.contribution_id === selectedContributionId && styles.selectedRecord]} onPress={() => setSelectedContributionId(row.contribution_id)}>
          <View style={styles.recordCopy}><Text style={styles.recordAmount}>{paymentMoney(row.amount_due)}</Text><Text style={styles.infoText}>Contribution {index + 1} - {getMonthName(period.month)} {period.year}</Text></View>
          <StatusPill status={row.proof_review_status === 'declined' ? 'proof_declined' : row.status} label={paymentStateLabel(row.payment_state)} />
        </TouchableOpacity>)}</View>

        {/* Current Contribution Status */}
        <View style={styles.section}>
          <View style={styles.card}>
            {displayedClub?.current_contribution ? <>
            <View style={styles.cardHeader}>
              <Text style={styles.cardTitle}>Selected Contribution</Text>
              <StatusPill label={paymentStateLabel(selectedContribution?.payment_state)} status={displayedClub?.current_contribution.proof_review_status === 'declined' ? 'proof_declined' : displayedClub?.current_contribution.status} />
            </View>

            <View style={styles.amountRow}>
              <Text style={styles.amountLabel}>Amount Due</Text>
              <Text style={styles.amountValue}>{paymentMoney(displayedClub?.current_contribution.amount_due)}</Text>
            </View>

            {selectedContribution && <Text>Confirmed Collected: {paymentMoney(selectedContribution.confirmed_amount)} · Outstanding: {paymentMoney(selectedContribution.outstanding_amount)}</Text>}
            {selectedContribution?.amount_paid != null && selectedContribution.confirmed_amount === 0 && selectedContribution.amount_paid > 0 && <Text>Recorded, unconfirmed: {paymentMoney(selectedContribution.amount_paid)}</Text>}
            <View style={styles.divider} />

            <View style={styles.infoRow}>
              <Ionicons name="calendar" size={16} color={Colors.textSecondary} />
              <Text style={styles.infoText}>{displayedClub?.current_contribution.due_date ? `Due date: ${displayedClub.current_contribution.due_date}` : 'Flexible contribution'}</Text>
            </View>

            {selectedContribution?.historical_only || (selectedContribution?.payment_state ? ['confirmed', 'excused'].includes(selectedContribution.payment_state) : ['confirmed', 'paid', 'excused'].includes(displayedClub?.current_contribution.status)) ? (
              <TouchableOpacity style={styles.buttonSecondary}>
                <Ionicons name="checkmark-circle" size={20} color={Colors.mediumGreen} />
                <Text style={styles.buttonSecondaryText}>{selectedContribution?.historical_only ? 'Historical contribution — read only' : selectedContribution?.payment_state === 'excused' ? 'Excused' : 'Payment Confirmed'}</Text>
              </TouchableOpacity>
            ) : displayedClub?.current_contribution.proof_review_status === 'declined' ? (
              <View>
                <Text style={styles.waitingText}>Proof Declined</Text>
                {!!displayedClub?.current_contribution.proof_decline_reason && (
                  <Text style={styles.infoText}>{displayedClub?.current_contribution.proof_decline_reason}</Text>
                )}
                <TouchableOpacity style={[styles.buttonOutline, uploading && styles.buttonDisabled]}
                  onPress={handleUploadProof} disabled={uploading}>
                  <Text style={styles.buttonOutlineText}>{uploading ? 'Uploading...' : 'Replace Proof'}</Text>
                </TouchableOpacity>
              </View>
            ) : displayedClub?.current_contribution.proof_uploaded ? (
              <View>
                <View style={styles.waitingContainer}>
                  <Ionicons name="time" size={20} color={Colors.gold} />
                  <Text style={styles.waitingText}>Awaiting treasurer confirmation</Text>
                </View>
                {displayedClub?.current_contribution.proof_delete_eligible && (
                  <TouchableOpacity style={[styles.buttonOutline, deletingProof && styles.buttonDisabled]}
                    onPress={handleDeleteProof} disabled={deletingProof || uploading}>
                    <Ionicons name="trash-outline" size={18} color={Colors.mediumGreen} />
                    <Text style={styles.buttonOutlineText}>{deletingProof ? 'Deleting...' : 'Delete Pending Proof'}</Text>
                  </TouchableOpacity>
                )}
              </View>
            ) : selectedContribution?.proof_eligible === false ? <Text style={styles.infoText}>Recorded amount is not confirmed. Contact your administrator.</Text> : (
              <TouchableOpacity
                style={[styles.button, uploading && styles.buttonDisabled]}
                onPress={handleUploadProof}
                disabled={uploading}
              >
                <Ionicons name="camera" size={20} color={Colors.white} />
                <Text style={styles.buttonText}>
                  {uploading ? 'Uploading...' : 'Upload Proof of Payment'}
                </Text>
              </TouchableOpacity>
            )}
            </> : <Text style={styles.infoText}>{selectedContributionId ? 'Requested contribution unavailable. Select a recorded contribution.' : (clubData.contributions?.length || 0) > 1 ? 'Select a contribution record.' : 'No contribution recorded for this month.'}</Text>}
          </View>
        </View>

            </ScrollView>
          </View>
        </View>
      </Modal>

      <Modal
        visible={historyExpanded}
        transparent
        animationType="fade"
        statusBarTranslucent
        onRequestClose={() => setHistoryExpanded(false)}
      >
        <View style={styles.clubPopupOverlay}>
          <View style={styles.clubPopupCard}>
            <View style={styles.clubPopupHeader}>
              <Text style={styles.clubPopupTitle}>Payment History</Text>
              <TouchableOpacity
                style={styles.clubPopupClose}
                accessibilityRole="button"
                accessibilityLabel="Close Payment History"
                onPress={() => setHistoryExpanded(false)}
              >
                <Ionicons name="close" size={22} color="#FFFFFF" />
              </TouchableOpacity>
            </View>
            <ScrollView style={styles.clubPopupScroll} contentContainerStyle={styles.clubPopupContent}>
          {clubData.payment_history.length > 0 ? (
            clubData.payment_history.map((payment, index) => (
              <View key={payment.contribution_id || index} style={styles.historyCard}>
                <View style={styles.historyHeader}>
                  <Text style={styles.historyMonth}>
                    {getMonthName(payment.month)} {payment.year}
                  </Text>
                  <StatusPill status={payment.status} label={paymentStateLabel(payment.payment_state)} />
                </View>
                <Text style={styles.historyAmount}>Recorded amount: {paymentMoney(payment.amount)}</Text>
                {payment.confirmed_amount !== undefined && <Text>Confirmed Collected: {paymentMoney(payment.confirmed_amount)} · Outstanding: {paymentMoney(payment.outstanding_amount)}</Text>}
              </View>
            ))
          ) : (
            <View style={styles.emptyHistory}>
              <Text style={styles.emptyHistoryText}>No payment history yet</Text>
            </View>
          )}

            </ScrollView>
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
  errorContainer: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    backgroundColor: Colors.lightBackground,
  },
  errorText: {
    fontSize: 16,
    color: Colors.textSecondary,
  },
  header: {
    backgroundColor: '#D9D9D9',
    borderBottomLeftRadius: 22,
    borderBottomRightRadius: 22,
    overflow: 'hidden',
    paddingTop: 60,
    paddingBottom: 20,
    paddingHorizontal: 24,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  backButton: {
    width: 40,
  },
  clubHeaderDivider: {
    height: 1,
    backgroundColor: "#BDBDBD",
    marginTop: 10,
  },
  clubSinceRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingTop: 7,
    paddingBottom: 2,
  },
  clubDateText: {
    color: "#26352D",
    fontSize: 10,
    fontWeight: "700",
    letterSpacing: 1,
  },
  clubSinceText: {
    color: "#26352D",
    fontSize: 10,
    fontWeight: "700",
    letterSpacing: 1,
  },
  accordionSection: {
    paddingHorizontal: 24,
    paddingTop: 24,
    backgroundColor: "#E4C447",
  },
  accordionHeader: {
    minHeight: 52,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    paddingVertical: 10,
    paddingHorizontal: 14,
    backgroundColor: "#E4C447",
    borderBottomWidth: 1,
    borderBottomColor: "#C8AD42",
  },
  accordionTitle: {
    flex: 1,
    color: "#26352D",
    fontSize: 18,
    fontWeight: "700",
    textAlign: "center",
  },
  clubPopupOverlay: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.62)',
    justifyContent: 'center',
    alignItems: 'center',
    paddingHorizontal: 18,
    paddingVertical: 28,
  },
  clubPopupCard: {
    width: '92%',
    maxWidth: 560,
    height: '75%',
    minHeight: '55%',
    maxHeight: '88%',
    backgroundColor: '#FFF8E8',
    borderColor: '#343A40',
    borderWidth: 3,
    borderRadius: 18,
    overflow: 'hidden',
  },
  clubPopupHeader: {
    minHeight: 58,
    backgroundColor: '#343A40',
    paddingLeft: 18,
    paddingRight: 12,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  clubPopupTitle: {
    color: '#FFFFFF',
    fontSize: 17,
    fontWeight: '700',
    flex: 1,
  },
  clubPopupClose: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: '#C96B45',
    alignItems: 'center',
    justifyContent: 'center',
  },
  clubPopupScroll: {
    flex: 1,
  },
  clubPopupContent: {
    flexGrow: 1,
    padding: 16,
    paddingBottom: 22,
  },
  openRecordsLink: {
    minHeight: 42,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "flex-end",
    gap: 8,
  },
  openRecordsText: {
    color: "#26352D",
    fontSize: 14,
    fontWeight: "600",
  },
  clubHeader: {
    width: '100%',
    backgroundColor: '#D9D9D9',
    paddingBottom: 8,
    paddingHorizontal: 20,
  },
  clubBackRow: {
    width: '100%',
    minHeight: 44,
    paddingTop: 4,
    alignItems: 'flex-start',
    justifyContent: 'center',
  },
  clubBackButton: {
    width: 44,
    height: 44,
    alignItems: 'center',
    justifyContent: 'center',
  },
  clubWelcomeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    marginTop: 12,
  },
  clubGreetingBlock: {
    flex: 1,
    minWidth: 0,
    justifyContent: 'center',
  },
  clubAvatarWrap: {
    position: 'relative',
    width: 156,
    height: 156,
    flexShrink: 0,
  },
  clubAvatarImage: {
    width: 148,
    height: 148,
    borderRadius: 74,
  },
  clubAvatarFallback: {
    width: 148,
    height: 148,
    borderRadius: 74,
    backgroundColor: Colors.primary,
    justifyContent: 'center',
    alignItems: 'center',
  },
  clubPhotoAction: {
    position: 'absolute',
    right: 0,
    bottom: 0,
    width: 38,
    height: 38,
    borderRadius: 19,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: Colors.textPrimary,
    borderWidth: 2,
    borderColor: Colors.lightBackground,
  },
  clubTitle: {
    color: '#000000',
    fontSize: 25,
    fontWeight: '400',
    textAlign: 'left',
    lineHeight: 31,
    paddingHorizontal: 0,
  },
  headerTitle: {
    fontSize: 20,
    fontWeight: '400',
    color: '#26352D',
    flex: 1,
    textAlign: 'center',
  },
  headerSpacer: {
    width: 40,
  },
  periodSelector: { padding: 16, backgroundColor: Colors.white, borderRadius: 12 },
  recordRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', paddingVertical: 16, borderBottomWidth: 1, borderBottomColor: Colors.cardBorder, gap: 8 },
  selectedRecord: { backgroundColor: Colors.primaryLight },
  recordCopy: { flex: 1, minWidth: 120 },
  recordAmount: { fontSize: 20, fontWeight: '700', color: Colors.textPrimary },
  section: {
    paddingHorizontal: 24,
    paddingTop: 24,
  },
  sectionTitle: {
    fontSize: 18,
    fontWeight: 'bold',
    color: Colors.textPrimary,
    marginBottom: 12,
  },
  card: {
    backgroundColor: Colors.white,
    padding: 20,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: Colors.cardBorder,
  },
  cardHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 16,
  },
  cardTitle: {
    fontSize: 16,
    fontWeight: '600',
    color: Colors.textPrimary,
  },
  amountRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 16,
  },
  amountLabel: {
    fontSize: 16,
    color: Colors.textSecondary,
  },
  amountValue: {
    fontSize: 28,
    fontWeight: 'bold',
    color: Colors.textPrimary,
  },
  divider: {
    height: 1,
    backgroundColor: Colors.cardBorder,
    marginVertical: 16,
  },
  infoRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginBottom: 16,
  },
  infoText: {
    fontSize: 14,
    color: Colors.textSecondary,
  },
  button: {
    backgroundColor: Colors.corporateBlue,
    paddingVertical: 16,
    borderRadius: 12,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
  },
  buttonDisabled: {
    opacity: 0.6,
  },
  buttonText: {
    color: Colors.white,
    fontSize: 16,
    fontWeight: 'bold',
  },
  buttonSecondary: {
    backgroundColor: Colors.lightBackground,
    paddingVertical: 16,
    borderRadius: 12,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
  },
  buttonSecondaryText: {
    color: Colors.mediumGreen,
    fontSize: 16,
    fontWeight: 'bold',
  },
  waitingContainer: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingVertical: 16,
    backgroundColor: Colors.lightGold,
    borderRadius: 12,
    marginBottom: 12,
  },
  waitingText: {
    color: Colors.gold,
    fontSize: 14,
    fontWeight: '600',
  },
  buttonOutline: {
    borderWidth: 1,
    borderColor: Colors.mediumGreen,
    paddingVertical: 12,
    borderRadius: 10,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
  },
  buttonOutlineText: {
    color: Colors.mediumGreen,
    fontSize: 14,
    fontWeight: '600',
  },
  historyCard: {
    backgroundColor: Colors.white,
    padding: 16,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: Colors.cardBorder,
    marginBottom: 8,
  },
  historyHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 8,
  },
  historyMonth: {
    fontSize: 16,
    fontWeight: '600',
    color: Colors.textPrimary,
  },
  historyAmount: {
    fontSize: 14,
    color: Colors.textSecondary,
  },
  emptyHistory: {
    backgroundColor: Colors.white,
    padding: 32,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: Colors.cardBorder,
    alignItems: 'center',
  },
  emptyHistoryText: {
    fontSize: 14,
    color: Colors.textSecondary,
  },
});
