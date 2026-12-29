import type {
  FindingReviewStatus,
  InspectionStatus,
  InspectionType,
  PropertyAreaStatus,
  UploadQueueStatus,
} from '../enums/index.js';
import type { AiFinding } from '../schemas/finding.js';

export interface PropertyAreaContract {
  id: string;
  propertyId: string;
  floorName: string;
  name: string;
  inspectionOrder: number;
  isRequired: boolean;
  status: PropertyAreaStatus;
}

export interface InspectionAreaContract {
  id: string;
  inspectionId: string;
  propertyAreaId: string;
  name: string;
  floorName: string;
  inspectionOrder: number;
  isRequired: boolean;
  completionStatus: string;
  uploadStatus: UploadQueueStatus;
  processingStatus: string;
  reviewStatus?: FindingReviewStatus;
}

export interface InspectionContract {
  id: string;
  propertyId: string;
  propertyName: string;
  address: string;
  technicianId: string;
  status: InspectionStatus;
  inspectionType: InspectionType;
  baselineInspectionId?: string | null;
  scheduledAt: string;
  areas: InspectionAreaContract[];
}

export interface FindingContract extends AiFinding {
  id: string;
  inspectionId: string;
  inspectionMediaId: string;
  reviewStatus: FindingReviewStatus;
}

export interface ApiErrorContract {
  statusCode: number;
  code: string;
  message: string;
  details: unknown[];
  requestId: string;
}

export * from './admin.js';
export * from './jobber-day.js';
export * from './jobber-mismatch.js';
export * from './jobber-job.js';
export * from './job-costs.js';
export * from './job-page-notes.js';
export * from './jobber-job-visits.js';
export * from './jobber-visit-change.js';
export * from './schedule-item.js';
export * from './schedule-jobber-job.js';
export * from './schedule-jobber-request.js';
export * from './work-order-suggestion.js';
export * from './xero.js';
export * from './xero-check.js';
export * from './xero-invoice-form.js';
export * from './ai-guidance.js';
export * from './finding-match.js';
export * from './api-gateway.js';
export * from './area-evidence.js';
export * from './password-policy.js';
export * from './area-checklist-template.js';
export * from './hvac-checklist.js';
export * from './occupied-checklist.js';
export * from './btm-lockbox.js';
export * from './standard-layout.js';
export * from './checklist-choices.js';
export * from './checklist-comment.js';
export * from './photo-capture-time.js';
export * from './visit-details.js';
export * from './visit-details-writer.js';
export * from './visit-services.js';
export * from './invoice-reminders.js';
export * from './job-notes.js';
export * from './job-summary.js';
export * from './area-classification.js';
export * from './inspection-scope.js';
export * from './property-location.js';
export * from './group-template-ops.js';
export * from './group-template-changes.js';
export * from './quarter-package-changes.js';
export * from './quarter-coverage.js';
export * from './plan-publish-check.js';
export * from './group-dates.js';
export * from './quarter-assignment.js';
export * from './quarter-plan.js';
export * from './reschedule-requests.js';
export * from './tbp-visit-plan.js';
export * from './time-segments.js';
export * from './route-plan.js';
export * from './visit-state.js';
export * from './zone-rotation.js';
export * from './live-route.js';
export * from './navigation.js';
export * from './nav-progress.js';
export * from './office-hours.js';
export * from './technician-location.js';
export * from './technician-task.js';
export * from './technician-timeline.js';
export * from './property-details.js';
export * from './inspection-on-file.js';
export * from './app-client.js';
export * from './place-kind.js';
export * from './property-service.js';
export * from './area-sequence.js';
export * from './technician-trail.js';
export * from './phone-number.js';
export * from './invoice-delivery.js';
export * from './invoices.js';
export * from './invoice-templates.js';
export * from './property-account.js';
export * from './invoice-reports.js';
export * from './invoice-edits.js';
export * from './invoice-batch.js';
export * from './invoice-companies.js';
export * from './invoice-settings.js';
export * from './invoice-billing-rules.js';
export * from './invoice-takeover.js';
export * from './actual-vs-budget.js';
export * from './actual-vs-budget-format.js';
export * from './actual-vs-budget-excel.js';
export * from './inventory.js';
export * from './purchasing.js';
export * from './purchase-orders.js';
export * from './receiving.js';
export * from './stock-pieces.js';
export * from './stock-slips.js';
export * from './stock-counts.js';
export * from './purchasing-codes.js';
export * from './purchasing-setup.js';
export * from './purchasing-roles.js';
export * from './purchasing-page.js';
export * from './phone-counts.js';
export * from './truck-stock.js';
export * from './inventory-monitoring.js';
export * from './inventory-import.js';
export * from './vendor-bills-xero.js';
export * from './jobs.js';
export * from './search.js';
export * from './video-storage.js';
export * from './inspection-title.js';
export * from './mapbox-usage.js';
export * from './visit-extras.js';
export * from './checklists.js';
export * from './it-switches.js';
export * from './route-order.js';
export * from './checklist-answers.js';
export * from './visit-notes.js';
export * from './office-job-notes.js';
export * from './other-materials.js';
export * from './visit-reminder.js';
export * from './visit-schedule-later.js';
export * from './plix-cameras.js';
