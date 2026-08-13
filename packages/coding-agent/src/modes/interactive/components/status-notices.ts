import type { Component } from "@synthryn/sypi-tui";
import type { ReadonlyFooterDataProvider } from "../../../core/footer-data-provider.ts";
import type { NotificationCenter } from "./notification-center.ts";
import { NoticesComponent } from "./notices.ts";

/**
 * The small top-right rail for persistent runtime statuses and transient
 * notifications. Keeping both projections in one overlay prevents either one
 * from reserving transcript or statusline rows.
 */
export class StatusNoticesComponent implements Component {
  private readonly notices: NoticesComponent;
  private readonly notifications: NotificationCenter;

  constructor(notifications: NotificationCenter, footerData: ReadonlyFooterDataProvider) {
    this.notifications = notifications;
    this.notices = new NoticesComponent(footerData);
  }

  render(width: number): string[] {
    return [...this.notifications.render(width), ...this.notices.render(width)];
  }

  invalidate(): void {
    this.notifications.invalidate();
    this.notices.invalidate();
  }

  dispose(): void {
    this.notifications.dispose();
  }
}
