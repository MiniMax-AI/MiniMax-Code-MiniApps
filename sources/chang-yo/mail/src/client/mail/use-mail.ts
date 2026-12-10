import { useQuery } from '@tanstack/react-query';
import { mailClient } from '../api';
export { mailClient };
export const mailStateKey = ['mail', 'state'] as const;
export const mailBoxKey = ['mail', 'box'] as const;
export const draftsKey = [...mailBoxKey, 'drafts'] as const;
export function useMailState() {
  return useQuery({ queryKey: mailStateKey, queryFn: mailClient.state }).data;
}
