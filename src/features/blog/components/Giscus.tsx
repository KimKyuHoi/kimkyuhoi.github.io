import React, { useEffect, useRef, useState } from 'react';
import styled from '@emotion/styled';
import { media } from '@/styles/media';
import { useThemeMode } from '@/hooks/useThemeMode';
import { Skeleton } from '@/ui/Skeleton';

// giscus.app에서 저장소를 고르면 나오는 값들. 공개 저장소의 공개 식별자라 코드에 둬도 된다.
const GISCUS = {
  repo: 'KimKyuHoi/kimkyuhoi.github.io',
  repoId: 'R_kgDOQPgFWg',
  category: 'Announcements',
  categoryId: 'DIC_kwDOQPgFWs4DMlbD',
} as const;

const GISCUS_ORIGIN = 'https://giscus.app';

const giscusTheme = (mode: string) => (mode === 'dark' ? 'dark' : 'light');

interface GiscusProps {
  // 지정하면 주소 대신 이 이름의 토론에 댓글이 모인다(방명록).
  term?: string;
}

const Giscus: React.FC<GiscusProps> = ({ term }) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const { mode } = useThemeMode();
  const [isLoading, setIsLoading] = useState(true);
  // 처음 붙일 때의 테마만 스크립트에 넘기고, 이후 바뀌는 테마는 아래에서 iframe에 메시지로 보낸다.
  const initialMode = useRef(mode);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    container.replaceChildren();
    setIsLoading(true);

    const script = document.createElement('script');
    script.src = `${GISCUS_ORIGIN}/client.js`;
    script.async = true;
    script.crossOrigin = 'anonymous';
    const attrs: Record<string, string> = {
      'data-repo': GISCUS.repo,
      'data-repo-id': GISCUS.repoId,
      'data-category': GISCUS.category,
      'data-category-id': GISCUS.categoryId,
      'data-mapping': term ? 'specific' : 'pathname',
      'data-strict': '0',
      'data-reactions-enabled': '1',
      'data-emit-metadata': '0',
      'data-input-position': 'bottom',
      'data-theme': giscusTheme(initialMode.current),
      'data-lang': 'ko',
      'data-loading': 'lazy',
    };
    if (term) attrs['data-term'] = term;
    for (const [key, value] of Object.entries(attrs)) script.setAttribute(key, value);
    container.appendChild(script);
  }, [term]);

  useEffect(() => {
    const iframe = containerRef.current?.querySelector<HTMLIFrameElement>('iframe.giscus-frame');
    iframe?.contentWindow?.postMessage(
      { giscus: { setConfig: { theme: giscusTheme(mode) } } },
      GISCUS_ORIGIN,
    );
  }, [mode]);

  useEffect(() => {
    const handler = (event: MessageEvent) => {
      if (event.origin !== GISCUS_ORIGIN) return;
      if (event.data && typeof event.data === 'object' && 'giscus' in event.data) {
        setIsLoading(false);
      }
    };
    window.addEventListener('message', handler);
    // 메시지가 오지 않아도 2초 뒤에는 보여 준다.
    const timer = setTimeout(() => setIsLoading(false), 2000);
    return () => {
      window.removeEventListener('message', handler);
      clearTimeout(timer);
    };
  }, []);

  return (
    <Comments>
      {isLoading && <Skeleton height="300px" />}
      <div
        ref={containerRef}
        style={isLoading ? { height: 0, overflow: 'hidden', visibility: 'hidden' } : {}}
      />
    </Comments>
  );
};

export default Giscus;

const Comments = styled.section`
  margin: 40px 0 10px;
  background: ${({ theme }) => theme.bg.surface};
  border-radius: ${({ theme }) => theme.radius.lg};
  padding: 20px;
  border: 1px solid ${({ theme }) => theme.border};
  box-shadow: ${({ theme }) => theme.shadow.soft};

  /* 폰에서는 상자를 벗겨 댓글이 화면 폭을 다 쓰게 한다. 댓글 위젯 안에도 여백이 있어, 상자까지 두르면 글 쓰는 칸이 너무 좁아진다. */
  ${media.phone} {
    padding: 0;
    border: none;
    border-radius: 0;
    box-shadow: none;
  }
`;
