import { customerDisplayOf, type CustomerDisplayFields } from '@hb-oms/shared';
import { useFeatureFlags } from './useFeatureFlags';

export function useCustomerDisplay(fallbackToName = false) {
  const { customerNameHidden } = useFeatureFlags();
  return {
    customerNameHidden,
    displayCustomer: (row: CustomerDisplayFields) => customerDisplayOf(row, customerNameHidden.value, fallbackToName),
  };
}
