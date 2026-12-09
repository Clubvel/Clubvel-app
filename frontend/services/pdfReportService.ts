/**
 * PDF Report Service for Clubvel App
 * Generates PDF reports for Treasurer Reports screen
 */

import * as Print from 'expo-print';
import * as Sharing from 'expo-sharing';
import { Platform } from 'react-native';

export interface ContributionData {
  member_name: string;
  status: string;
  amount_due: number;
  amount_paid: number;
  payment_date?: string;
}

export interface ClubSummary {
  id: string;
  name: string;
  member_count: number;
  collected: number;
  expected: number;
  late_count: number;
}

export interface ReportData {
  reportType: 'monthly' | 'quarterly' | 'annual' | 'member';
  treasurerName: string;
  generatedDate: string;
  period: string;
  clubs: ClubSummary[];
  contributions?: ContributionData[];
  summary: {
    totalCollected: number;
    totalExpected: number;
    collectionRate: number;
    totalMembers: number;
    latePayments: number;
  };
}

// Format currency in South African Rand
const formatCurrency = (amount: number): string => {
  return `R${amount.toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ',')}`;
};

// Generate HTML template for PDF
const generateReportHTML = (data: ReportData): string => {
  const clubRows = data.clubs.map(club => `
    <tr>
      <td>${club.name}</td>
      <td style="text-align: center;">${club.member_count}</td>
      <td style="text-align: right;">${formatCurrency(club.collected)}</td>
      <td style="text-align: right;">${formatCurrency(club.expected)}</td>
      <td style="text-align: center;">${club.late_count}</td>
      <td style="text-align: right;">${club.expected > 0 ? ((club.collected / club.expected) * 100).toFixed(1) : '0.0'}%</td>
    </tr>
  `).join('');

  const contributionRows = data.contributions ? data.contributions.map(c => `
    <tr>
      <td>${c.member_name}</td>
      <td style="text-align: center;">
        <span class="status-${c.status.toLowerCase()}">${c.status}</span>
      </td>
      <td style="text-align: right;">${formatCurrency(c.amount_due)}</td>
      <td style="text-align: right;">${formatCurrency(c.amount_paid)}</td>
      <td style="text-align: center;">${c.payment_date || '-'}</td>
    </tr>
  `).join('') : '';

  return `
    <!DOCTYPE html>
    <html>
    <head>
      <meta charset="UTF-8">
      <meta name="viewport" content="width=device-width, initial-scale=1.0">
      <title>Clubvel Report</title>
      <style>
        * {
          margin: 0;
          padding: 0;
          box-sizing: border-box;
        }
        body {
          font-family: 'Helvetica Neue', Arial, sans-serif;
          font-size: 12px;
          color: #333;
          padding: 20px;
          background: #fff;
        }
        .header {
          text-align: center;
          padding-bottom: 20px;
          border-bottom: 2px solid #3F4145;
          margin-bottom: 20px;
        }
        .logo {
          font-size: 30px;
          font-weight: bold;
          color: #3F4145;
          margin-bottom: 5px;
          letter-spacing: 0.2px;
        }
        .subtitle {
          font-size: 13px;
          color: #3F4145;
          letter-spacing: 0.2px;
        }
        .report-title {
          font-size: 20px;
          color: #3F4145;
          margin: 20px 0 10px 0;
          text-transform: uppercase;
        }
        .report-meta {
          display: flex;
          justify-content: space-between;
          margin-bottom: 20px;
          font-size: 11px;
          color: #666;
        }
        .summary-cards {
          display: flex;
          gap: 15px;
          margin-bottom: 25px;
        }
        .summary-card {
          flex: 1;
          background: #f8f9fa;
          border: 1px solid #e0e0e0;
          border-radius: 8px;
          padding: 15px;
          text-align: center;
        }
        .summary-card.highlight {
          background: #3F4145;
          color: #fff;
        }
        .summary-card.highlight .card-value {
          color: #F97316;
        }
        .card-label {
          font-size: 10px;
          text-transform: uppercase;
          color: #888;
          margin-bottom: 5px;
        }
        .summary-card.highlight .card-label {
          color: #aaa;
        }
        .card-value {
          font-size: 18px;
          font-weight: bold;
          color: #3F4145;
        }
        table {
          width: 100%;
          border-collapse: collapse;
          margin-bottom: 25px;
        }
        th {
          background: #3F4145;
          color: #fff;
          padding: 10px 8px;
          text-align: left;
          font-size: 11px;
          text-transform: uppercase;
        }
        td {
          padding: 10px 8px;
          border-bottom: 1px solid #e0e0e0;
          font-size: 11px;
        }
        tr:nth-child(even) {
          background: #f8f9fa;
        }
        .status-confirmed, .status-paid {
          color: #28a745;
          font-weight: bold;
        }
        .status-pending {
          color: #ffc107;
          font-weight: bold;
        }
        .status-late, .status-overdue {
          color: #dc3545;
          font-weight: bold;
        }
        .section-title {
          font-size: 14px;
          color: #3F4145;
          margin: 20px 0 10px 0;
          padding-bottom: 5px;
          border-bottom: 1px solid #F97316;
        }
        .footer {
          margin-top: 30px;
          padding-top: 15px;
          border-top: 1px solid #e0e0e0;
          text-align: center;
          font-size: 10px;
          color: #888;
        }
        .watermark {
          position: fixed;
          bottom: 20px;
          right: 20px;
          font-size: 8px;
          color: #ccc;
        }
        @media print {
          body { padding: 0; }
          .summary-cards { page-break-inside: avoid; }
          table { page-break-inside: auto; }
          tr { page-break-inside: avoid; }
        }
      </style>
    </head>
    <body>
      <div class="header">
        <div class="logo">Clubvel</div>
        <div class="subtitle">save, plan, grow together</div>
      </div>

      <div class="report-title">${data.reportType.charAt(0).toUpperCase() + data.reportType.slice(1)} Financial Report</div>
      
      <div class="report-meta">
        <div>
          <strong>Treasurer:</strong> ${data.treasurerName}<br>
          <strong>Period:</strong> ${data.period}
        </div>
        <div style="text-align: right;">
          <strong>Generated:</strong> ${data.generatedDate}<br>
          <strong>Report ID:</strong> RPT-${Date.now().toString(36).toUpperCase()}
        </div>
      </div>

      <div class="summary-cards">
        <div class="summary-card highlight">
          <div class="card-label">Total Collected</div>
          <div class="card-value">${formatCurrency(data.summary.totalCollected)}</div>
        </div>
        <div class="summary-card">
          <div class="card-label">Expected</div>
          <div class="card-value">${formatCurrency(data.summary.totalExpected)}</div>
        </div>
        <div class="summary-card">
          <div class="card-label">Collection Rate</div>
          <div class="card-value">${data.summary.collectionRate.toFixed(1)}%</div>
        </div>
        <div class="summary-card">
          <div class="card-label">Late Payments</div>
          <div class="card-value" style="color: ${data.summary.latePayments > 0 ? '#dc3545' : '#28a745'};">
            ${data.summary.latePayments}
          </div>
        </div>
      </div>

      <div class="section-title">Club Summary</div>
      <table>
        <thead>
          <tr>
            <th>Club Name</th>
            <th style="text-align: center;">Members</th>
            <th style="text-align: right;">Collected</th>
            <th style="text-align: right;">Expected</th>
            <th style="text-align: center;">Late</th>
            <th style="text-align: right;">Rate</th>
          </tr>
        </thead>
        <tbody>
          ${clubRows}
        </tbody>
      </table>

      ${data.contributions && data.contributions.length > 0 ? `
        <div class="section-title">Member Contributions</div>
        <table>
          <thead>
            <tr>
              <th>Member Name</th>
              <th style="text-align: center;">Status</th>
              <th style="text-align: right;">Due</th>
              <th style="text-align: right;">Paid</th>
              <th style="text-align: center;">Date</th>
            </tr>
          </thead>
          <tbody>
            ${contributionRows}
          </tbody>
        </table>
      ` : ''}

      <div class="footer">
        This report was automatically generated by Clubvel.<br>
        For questions, contact your group administrator.
      </div>

      <div class="watermark">
        Clubvel © ${new Date().getFullYear()}
      </div>
    </body>
    </html>
  `;
};

// Generate and share PDF report
export const generatePDFReport = async (data: ReportData): Promise<{ success: boolean; message: string; uri?: string }> => {
  try {
    const html = generateReportHTML(data);
    
    // Generate PDF
    const { uri } = await Print.printToFileAsync({
      html,
      base64: false,
    });

    return {
      success: true,
      message: 'Report generated successfully',
      uri: uri,
    };
  } catch (error) {
    console.error('PDF generation error:', error);
    return {
      success: false,
      message: `Failed to generate PDF: ${error}`,
    };
  }
};

// Share generated PDF
export const sharePDFReport = async (uri: string): Promise<{ success: boolean; message: string }> => {
  try {
    // Check if sharing is available
    const isAvailable = await Sharing.isAvailableAsync();
    
    if (!isAvailable) {
      return {
        success: false,
        message: 'Sharing is not available on this device',
      };
    }

    await Sharing.shareAsync(uri, {
      mimeType: 'application/pdf',
      dialogTitle: 'Share Clubvel Report',
      UTI: 'com.adobe.pdf',
    });

    return {
      success: true,
      message: 'Report shared successfully',
    };
  } catch (error) {
    console.error('Sharing error:', error);
    return {
      success: false,
      message: `Failed to share PDF: ${error}`,
    };
  }
};

// Print PDF directly
export const printPDFReport = async (data: ReportData): Promise<{ success: boolean; message: string }> => {
  try {
    const html = generateReportHTML(data);
    
    await Print.printAsync({
      html,
    });

    return {
      success: true,
      message: 'Print dialog opened',
    };
  } catch (error) {
    console.error('Print error:', error);
    return {
      success: false,
      message: `Failed to print: ${error}`,
    };
  }
};


// Member-facing payment statement. Kept separate from the treasurer report.
export interface MemberStatementActivity {
  contributionPeriod: string;
  status: string;
  expectedAmount: number;
  confirmedAmount: number;
  outstandingAmount: number;
  membershipReference?: string | null;
  referenceNumber?: string | null;
  activityDate?: string | null;
  submittedDate?: string | null;
  confirmationDate?: string | null;
}

export interface MemberStatementClub {
  id: string;
  name: string;
  confirmedTotal: number;
  outstandingTotal: number;
  activities: MemberStatementActivity[];
}

export interface MemberStatementData {
  memberName: string;
  generatedDate: string;
  periodLabel: string;
  filtersLabel: string;
  clubs: MemberStatementClub[];
}

const escapeStatementHTML = (value: unknown): string =>
  String(value ?? '').replace(/[&<>"']/g, character => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  })[character] || character);

const statementCurrency = (value: number): string =>
  formatCurrency(Number.isFinite(value) ? value : 0);

const statementDate = (value?: string | null): string => {
  if (!value) return '-';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '-' : date.toLocaleDateString('en-ZA');
};

const generateMemberStatementHTML = (data: MemberStatementData): string => {
  const clubSections = data.clubs.map(club => {
    const rows = club.activities.map(activity => `
      <article class="activity">
        <div class="activity-heading">
          <strong>${escapeStatementHTML(activity.contributionPeriod)}</strong>
          <span class="activity-status">${escapeStatementHTML(activity.status)}</span>
        </div>
        <div class="amount-grid">
          <div><span>Expected</span><strong>${statementCurrency(activity.expectedAmount)}</strong></div>
          <div><span>Confirmed</span><strong>${statementCurrency(activity.confirmedAmount)}</strong></div>
          <div><span>Outstanding now</span><strong>${statementCurrency(activity.outstandingAmount)}</strong></div>
        </div>
        <div class="activity-details">
          <div><span>Member reference:</span> ${escapeStatementHTML(activity.membershipReference || '-')}</div>
          <div><span>Proof reference:</span> ${escapeStatementHTML(activity.referenceNumber || '-')}</div>
          <div><span>Activity date:</span> ${escapeStatementHTML(statementDate(activity.activityDate))}</div>
          <div><span>Proof submitted:</span> ${escapeStatementHTML(statementDate(activity.submittedDate))}</div>
          <div><span>Confirmed date:</span> ${escapeStatementHTML(statementDate(activity.confirmationDate))}</div>
        </div>
      </article>
    `).join('');

    return `
      <section class="club">
        <h2>${escapeStatementHTML(club.name)}</h2>
        <div class="totals">
          <div><span>Confirmed</span><strong>${statementCurrency(club.confirmedTotal)}</strong></div>
          <div><span>Current outstanding balance (not a payment)</span><strong>${statementCurrency(club.outstandingTotal)}</strong></div>
        </div>
        <div class="activities">
          ${rows || '<p class="empty">No activity in this reporting period.</p>'}
        </div>
      </section>
    `;
  }).join('');

  return `
    <!DOCTYPE html>
    <html>
    <head>
      <meta charset="UTF-8">
      <meta name="viewport" content="width=device-width, initial-scale=1.0">
      <title>Clubvel Member Payment Statement</title>
      <style>
        * { box-sizing: border-box; }
        body {
          font-family: Arial, Helvetica, sans-serif;
          color: #26352D;
          font-size: 10px;
          padding: 24px;
          background: #FFFFFF;
        }
        header {
          border-bottom: 4px solid #E4C447;
          padding-bottom: 14px;
          margin-bottom: 18px;
        }
        .brand { font-size: 25px; font-weight: 800; letter-spacing: .3px; }
        h1 { font-size: 19px; margin: 14px 0 8px; }
        h2 { font-size: 15px; margin: 0 0 10px; }
        .muted { color: #66706B; line-height: 1.6; }
        .meta { margin-top: 10px; }
        .club { margin: 22px 0; page-break-inside: avoid; }
        .totals {
          display: flex;
          gap: 8px;
          margin: 10px 0;
        }
        .totals div {
          flex: 1;
          padding: 10px;
          background: #F5F5F2;
          border-left: 3px solid #E4C447;
        }
        .totals span { display: block; color: #66706B; margin-bottom: 5px; }
        .totals strong { font-size: 12px; }
        .activities { margin-top: 10px; }
        .activity {
          border: 1px solid #E5E5E5;
          border-radius: 6px;
          padding: 10px;
          margin: 0 0 10px;
          page-break-inside: avoid;
        }
        .activity-heading {
          display: flex;
          justify-content: space-between;
          gap: 10px;
          padding-bottom: 8px;
          border-bottom: 1px solid #E5E5E5;
        }
        .activity-status { font-weight: 700; }
        .amount-grid {
          display: flex;
          gap: 8px;
          margin: 9px 0;
        }
        .amount-grid div {
          flex: 1;
          min-width: 0;
          padding: 7px;
          background: #F5F5F2;
        }
        .amount-grid span, .amount-grid strong { display: block; }
        .amount-grid span { color: #66706B; font-size: 8px; margin-bottom: 4px; }
        .amount-grid strong { font-size: 10px; overflow-wrap: anywhere; }
        .activity-details {
          display: grid;
          grid-template-columns: 1fr 1fr;
          gap: 5px 12px;
          overflow-wrap: anywhere;
        }
        .activity-details span { color: #66706B; }
        .empty { color: #66706B; padding: 10px 0; }
        footer {
          border-top: 1px solid #DDDDDD;
          margin-top: 25px;
          padding-top: 10px;
          color: #66706B;
        }
        @media print {
          body { padding: 12px; }
          .club { page-break-inside: avoid; }
        }
      </style>
    </head>
    <body>
      <header>
        <div class="brand">Clubvel</div>
        <div class="muted">Member payment statement</div>
        <h1>My Payment Report</h1>
        <div><strong>Member:</strong> ${escapeStatementHTML(data.memberName)}</div>
        <div class="meta muted">
          <div><strong>Reporting period:</strong> ${escapeStatementHTML(data.periodLabel)}</div>
          <div><strong>Filters:</strong> ${escapeStatementHTML(data.filtersLabel)}</div>
          <div><strong>Generated:</strong> ${escapeStatementHTML(data.generatedDate)}</div>
        </div>
      </header>

      ${clubSections || '<p>No contribution activity was found for the selected filters.</p>'}

      <footer>
        This statement was generated by Clubvel from the member contribution records available at the time of generation.
        Proofs awaiting treasurer confirmation are shown by status and are not counted as confirmed payments.
        Contribution periods are accounting periods and are not necessarily transaction dates.
      </footer>
    </body>
    </html>
  `;
};

export const generateMemberStatementPDF = async (
  data: MemberStatementData
): Promise<{ success: boolean; message: string; uri?: string }> => {
  try {
    const html = generateMemberStatementHTML(data);
    const { uri } = await Print.printToFileAsync({ html, base64: false });

    return {
      success: true,
      message: 'Member statement generated successfully',
      uri,
    };
  } catch (error) {
    console.error('Member statement PDF generation error:', error);
    return {
      success: false,
      message: `Failed to generate member statement: ${error}`,
    };
  }
};
