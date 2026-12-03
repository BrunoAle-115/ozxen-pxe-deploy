import React, { useEffect, useRef } from 'react';
// @ts-ignore
import { actionButton, liveButton } from './ux/action-button/action-button.js';

interface UiPeakActionButtonProps {
  idleText: string;
  loadingText: string;
  successText: string;
  errorText?: string;
  onAction: () => Promise<void>;
  id?: string;
}

export default function UiPeakActionButton({
  idleText,
  loadingText,
  successText,
  errorText = 'Reintentar',
  onAction,
  id,
}: UiPeakActionButtonProps) {
  const btnRef = useRef<HTMLButtonElement | null>(null);
  const actionRef = useRef(onAction);
  actionRef.current = onAction;

  useEffect(() => {
    const el = btnRef.current;
    if (!el) return;
    const cleanupAction = actionButton(el, async () => {
      await actionRef.current();
    });
    const cleanupLive = liveButton(el);
    return () => {
      if (typeof cleanupAction === 'function') cleanupAction();
      if (typeof cleanupLive === 'function') cleanupLive();
    };
  }, []);

  return (
    <button ref={btnRef} id={id} className="ui-btn" data-variant="filled" data-state="idle" type="button">
      <span className="ui-btn__face" data-face="idle">{idleText}</span>
      <span className="ui-btn__face" data-face="loading">
        <span className="ui-btn__spin" />
        {loadingText}
      </span>
      <span className="ui-btn__face" data-face="success">
        <svg className="ui-btn__icon ui-btn__icon--check" viewBox="0 0 16 16" aria-hidden="true">
          <path pathLength={1} d="M3.5 8.5l3 3 6-7" />
        </svg>
        {successText}
      </span>
      <span className="ui-btn__face" data-face="error">
        <svg className="ui-btn__icon" viewBox="0 0 16 16" aria-hidden="true">
          <path d="M12.6 8a4.6 4.6 0 1 1-1.4-3.3M12.6 2.6v2.6H10" />
        </svg>
        {errorText}
      </span>
    </button>
  );
}
