import type { DaysComApi } from '@dayscom/contracts';

declare global {
  interface Window {
    daysCom: DaysComApi;
  }
}

export {};
