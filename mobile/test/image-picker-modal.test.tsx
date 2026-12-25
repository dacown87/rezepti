import React from 'react';
import { render, screen, waitFor } from '@testing-library/react-native';
import { beforeEach, describe, expect, it, vi } from 'vitest';

(globalThis as { React?: typeof React }).React = React;

vi.mock('@/components/icons', () => {
  const icon = () => React.createElement('Icon');
  return { CheckCircle: icon, Search: icon };
});
vi.mock('react-native', () => {
  const wrap = (type: string) => ({ children, ...props }: Record<string, unknown>) =>
    React.createElement(type, props, children as React.ReactNode);
  return {
    View: wrap('View'),
    Text: wrap('Text'),
    Image: wrap('Image'),
    Pressable: wrap('Pressable'),
    TextInput: wrap('TextInput'),
    ActivityIndicator: wrap('ActivityIndicator'),
    ScrollView: wrap('ScrollView'),
  };
});
vi.mock('react-native-safe-area-context', () => ({
  SafeAreaView: ({ children }: { children?: React.ReactNode }) => React.createElement('SafeAreaView', null, children),
}));
vi.mock('@react-native-async-storage/async-storage', () => ({
  default: { getItem: vi.fn(async () => '8') },
}));
vi.mock('@/utils/server-url', () => ({ getServerUrl: vi.fn(async () => 'https://api.test') }));
vi.mock('@/utils/auth', () => ({
  getAuthSession: vi.fn(async () => ({ access_token: 'token-1', user: { id: 'u1' } })),
  refreshAuthSession: vi.fn(async () => null),
  getAuthHeaders: vi.fn(async () => ({ Authorization: 'Bearer token-1' })),
}));

const { ImagePickerModal } = await import('@/components/ImagePickerModal');
const fetchMock = vi.fn();

async function open() {
  await render(<ImagePickerModal images={[]} initialQuery="Käse Spätzle" imageCount={8} onSelect={async () => {}} onSkip={() => {}} />);
}

describe('ImagePickerModal search', () => {
  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
  });

  it('sends the signed-in user token, because the route requires a login', async () => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ images: ['https://img.test/1.jpg'] }), { status: 200 }));
    await open();
    await waitFor(() => expect(screen.getByText('Suchergebnisse')).toBeTruthy());

    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://api.test/api/v1/images/search?q=K%C3%A4se%20Sp%C3%A4tzle&limit=8');
    expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer token-1');
  });

  it('shows an error instead of "no results" when the server rejects the request', async () => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ error: { code: 'token_expired', message: 'x' } }), { status: 401 }));
    await open();
    await waitFor(() => expect(screen.getByText(/Suche fehlgeschlagen/)).toBeTruthy());
  });
});
