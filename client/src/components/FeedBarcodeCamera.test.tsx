import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { FeedBarcodeCamera } from './FeedBarcodeCamera';

const originalMedia = Object.getOwnPropertyDescriptor(navigator, 'mediaDevices');
const originalSecure = Object.getOwnPropertyDescriptor(window, 'isSecureContext');
const originalVisibility = Object.getOwnPropertyDescriptor(document, 'visibilityState');
const restore = (object: object, property: string, descriptor?: PropertyDescriptor) => {
  if (descriptor) Object.defineProperty(object, property, descriptor);
  else Reflect.deleteProperty(object, property);
};
beforeEach(() => {
  Object.defineProperty(window, 'isSecureContext', { configurable: true, value: true });
  Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
});
afterEach(() => {
  cleanup(); vi.restoreAllMocks();
  restore(navigator, 'mediaDevices', originalMedia);
  restore(window, 'isSecureContext', originalSecure);
  restore(document, 'visibilityState', originalVisibility);
});

it('does not request camera access until the user opts in; releases late permission after closing', async () => {
  const stop = vi.fn();
  let grant!: (media: MediaStream) => void;
  const request = vi.fn(() => new Promise<MediaStream>(resolve => { grant = resolve; }));
  Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia: request } });
  const onScan = vi.fn();
  const view = render(<FeedBarcodeCamera disabled={false} onScan={onScan} />);
  expect(request).not.toHaveBeenCalled();
  await userEvent.click(screen.getByRole('button', { name: 'カメラでバーコードを読む' }));
  expect(request).toHaveBeenCalledWith(expect.objectContaining({ audio: false }));
  view.unmount();
  grant({ getTracks: () => [{ stop }] } as unknown as MediaStream);
  await waitFor(() => expect(stop).toHaveBeenCalledOnce());
  expect(onScan).not.toHaveBeenCalled();
});
