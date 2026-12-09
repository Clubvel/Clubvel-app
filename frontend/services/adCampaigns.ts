/**
 * Clubvel Advertising Campaign Catalogue
 *
 * This is the single frontend source for illustrative advertising content.
 * It does not represent live advertiser partnerships or active offers.
 *
 * Future campaign delivery can be moved to the backend without changing
 * the presentation components.
 */

export type CampaignStatus = 'demo' | 'active';

export interface SponsoredOfferCampaign {
  id: string;
  advertiser: string;
  title: string;
  description: string;
  ctaLabel: string;
  status: CampaignStatus;
  disclaimer: string;
}

export interface SpotlightCampaign {
  id: string;
  advertiserLabel: string;
  eyebrow: string;
  headline: string;
  description: string;
  videoLabel: string;
  videoSubtext: string;
  sponsorFootnote: string;
  bottomTitle: string;
  bottomDescription: string;
  ctaLabel: string;
  status: CampaignStatus;
  disclaimer: string;
}

export type CampaignPlacement =
  | 'member_home'
  | 'member_claims'
  | 'member_payments'
  | 'member_community'
  | 'member_club'
  | 'treasurer_dashboard'
  | 'treasurer_contributions'
  | 'treasurer_reports'
  | 'treasurer_members'
  | 'treasurer_claims';

export interface SpotlightFeedCampaign {
  placements: CampaignPlacement[];
  id: string;
  advertiser: string;
  eyebrow: string;
  headline: string;
  description: string;
  label: string;
  backgroundColor: string;
  videoSource?: string | number | null;
  status: CampaignStatus;
  disclaimer: string;
}

export interface BannerCampaign {
  id: string;
  title: string;
  body: string;
  ctaLabel: string;
  status: CampaignStatus;
}

export const sponsoredOfferCampaign: SponsoredOfferCampaign = {
  id: 'clubvel-sponsored-offer-demo',
  advertiser: 'Illustrative campaign',
  title: 'Make your group savings go further',
  description: 'Explore financial products and services designed around your goals.',
  ctaLabel: 'Learn more',
  status: 'demo',
  disclaimer:
    'Illustrative demonstration content only. No advertiser partnership or active financial offer is represented.',
};

export const spotlightCampaign: SpotlightCampaign = {
  id: 'clubvel-spotlight-demo',
  advertiserLabel: 'CLUBVEL DEMO',
  eyebrow: 'ILLUSTRATIVE SPONSORED MESSAGE',
  headline: 'Small steps today.\nMore possibilities tomorrow.',
  description:
    'Discover financial products, services and ideas that could support your goals.',
  videoLabel: 'VIDEO CREATIVE PLACEHOLDER',
  videoSubtext: 'Approved advertiser video content will appear here.',
  sponsorFootnote:
    'Illustrative demonstration only. No advertiser is connected.',
  bottomTitle: 'Discover something useful',
  bottomDescription:
    'Sponsored campaigns can introduce members to relevant financial products and services.',
  ctaLabel: 'LEARN MORE',
  status: 'demo',
  disclaimer:
    'This is a campaign preview. Advertiser links, campaign tracking and live advertiser content are not connected.',
};

export const spotlightFeedCampaigns: SpotlightFeedCampaign[] = [
  {
    id: 'clubvel-demo-savings',
    placements: [
      'member_home',
      'member_payments',
      'member_club',
      'treasurer_dashboard',
      'treasurer_contributions',
      'treasurer_reports',
    ],
    advertiser: spotlightCampaign.advertiserLabel,
    eyebrow: 'ILLUSTRATIVE SPONSORED MESSAGE',
    headline: 'Small steps today.\nMore possibilities tomorrow.',
    description: 'Discover ideas and services that could support your savings goals.',
    label: 'DEMO CREATIVE · VIDEO NOT YET AVAILABLE',
    backgroundColor: '#26352D',
    videoSource: null,
    status: 'demo',
    disclaimer: 'Illustrative content only. No advertiser is connected.',
  },
  {
    id: 'clubvel-demo-protection',
    placements: [
      'member_claims',
      'member_club',
      'treasurer_members',
      'treasurer_claims',
    ],
    advertiser: 'CLUBVEL DEMO',
    eyebrow: 'ILLUSTRATIVE SPONSORED MESSAGE',
    headline: 'Protect what matters.',
    description: 'Explore information about financial protection for you and your community.',
    label: 'DEMO CREATIVE · VIDEO NOT YET AVAILABLE',
    backgroundColor: '#343A40',
    videoSource: null,
    status: 'demo',
    disclaimer: 'Illustrative content only. No advertiser is connected.',
  },
  {
    id: 'clubvel-demo-community',
    placements: [
      'member_community',
      'member_club',
      'treasurer_dashboard',
      'treasurer_members',
      'treasurer_contributions',
    ],
    advertiser: 'CLUBVEL DEMO',
    eyebrow: 'ILLUSTRATIVE SPONSORED MESSAGE',
    headline: 'Your goals. Your community.',
    description: 'Discover financial ideas designed around the way groups save together.',
    label: 'DEMO CREATIVE · VIDEO NOT YET AVAILABLE',
    backgroundColor: '#6A493D',
    videoSource: null,
    status: 'demo',
    disclaimer: 'Illustrative content only. No advertiser is connected.',
  },
];

export const bannerCampaigns: BannerCampaign[] = [
  {
    id: 'clubvel-banner-savings-demo',
    title: 'Build towards your savings goals',
    body: 'Explore ideas and resources to help your group plan its financial future.',
    ctaLabel: 'Learn More',
    status: 'demo',
  },
  {
    id: 'clubvel-banner-protection-demo',
    title: 'Think about protecting what matters',
    body: 'Discover information about financial protection for you and your community.',
    ctaLabel: 'Learn More',
    status: 'demo',
  },
  {
    id: 'clubvel-banner-financial-wellbeing-demo',
    title: 'Your financial journey matters',
    body: 'Explore resources designed to support better financial decisions.',
    ctaLabel: 'Learn More',
    status: 'demo',
  },
];


export interface ClaimsRetailCampaign {
  id: string;
  title: string;
  description: string;
  ctaLabel: string;
  status: CampaignStatus;
  disclaimer: string;
}

export const claimsRetailCampaign: ClaimsRetailCampaign = {
  id: 'clubvel-claims-retail-demo',
  title: 'A little something for your home.',
  description:
    'Explore appliances, furniture and everyday essentials from retailers. This demonstration does not represent a live offer.',
  ctaLabel: 'Explore products',
  status: 'demo',
  disclaimer:
    'Illustrative demonstration content only. No retailer partnership, product availability, pricing or active offer is represented.',
};
