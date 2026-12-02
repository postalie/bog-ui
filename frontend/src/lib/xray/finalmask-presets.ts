import type { TcpMask } from '@/schemas/protocols/stream/finalmask';

// Ready fragment setups in the strict single-range shape every xray-core accepts.
export const TCP_MASK_PRESETS: Readonly<Record<string, TcpMask[]>> = Object.freeze({
  'tlshello 100-200': [
    {
      type: 'fragment',
      settings: { packets: 'tlshello', length: '100-200', delay: '10-20', maxSplit: '100-200' },
    },
  ],
  'packets 1-3': [
    {
      type: 'fragment',
      settings: { packets: '1-3', length: '50-100', delay: '10-20', maxSplit: '100-200' },
    },
  ],
});
