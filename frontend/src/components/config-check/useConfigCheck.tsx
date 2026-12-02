import { useCallback, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Modal, Tag } from 'antd';
import { ExclamationCircleFilled, ToolOutlined } from '@ant-design/icons';

import { HttpUtil, type Msg } from '@/utils';
import { ConfigCheckSchema, type ConfigProblem } from '@/schemas/configCheck';
import './ConfigCheck.css';

// send(force) performs the apply; force=true asks the server to skip the config check.
export type ConfigApply<T> = (force: boolean) => Promise<Msg<T>>;
export type ConfigCheckRunner = <T>(send: ConfigApply<T>) => Promise<Msg<T> | null>;

const SOURCE_COLORS: Record<string, string> = {
  bind: 'orange',
  xray: 'red',
  build: 'volcano',
  template: 'magenta',
};

// Runs an apply the server checks first. Problems open a dialog: Fix returns to the editor;
// Apply anyway re-sends with force after warning that the core and panel may go down.
export function useConfigCheck() {
  const { t } = useTranslation();
  const [modal, modalHolder] = Modal.useModal();
  const [problems, setProblems] = useState<ConfigProblem[] | null>(null);
  const [forceable, setForceable] = useState(true);
  const [forcing, setForcing] = useState(false);
  const pending = useRef<{
    send: ConfigApply<unknown>;
    resolve: (msg: Msg<unknown> | null) => void;
  }>(null);

  const run = useCallback(async <T,>(send: ConfigApply<T>): Promise<Msg<T> | null> => {
    const msg = await send(false);
    const check = !msg.success ? ConfigCheckSchema.safeParse(msg.obj) : null;
    if (!check?.success) {
      HttpUtil._handleMsg(msg);
      return msg;
    }
    setProblems(check.data.problems);
    setForceable(check.data.forceable);
    return new Promise<Msg<T> | null>((resolve) => {
      pending.current = {
        send: send as ConfigApply<unknown>,
        resolve: resolve as (msg: Msg<unknown> | null) => void,
      };
    });
  }, []);

  function close(result: Msg<unknown> | null) {
    pending.current?.resolve(result);
    pending.current = null;
    setProblems(null);
  }

  function confirmForce() {
    modal.confirm({
      title: t('configCheck.confirmTitle'),
      icon: <ExclamationCircleFilled aria-hidden />,
      content: t('configCheck.confirmContent'),
      okText: t('configCheck.forceApply'),
      okButtonProps: { danger: true },
      cancelText: t('cancel'),
      onOk: async () => {
        const current = pending.current;
        if (!current) return;
        setForcing(true);
        try {
          const msg = await current.send(true);
          HttpUtil._handleMsg(msg);
          close(msg);
        } finally {
          setForcing(false);
        }
      },
    });
  }

  const holder: ReactNode = (
    <>
      {modalHolder}
      <Modal
        open={problems !== null}
        title={
          <span className="config-check-title">
            <ExclamationCircleFilled aria-hidden />
            {t('configCheck.title')}
          </span>
        }
        width={640}
        onCancel={() => close(null)}
        footer={[
          <Button
            key="fix"
            type="primary"
            icon={<ToolOutlined aria-hidden />}
            onClick={() => close(null)}
          >
            {t('configCheck.fix')}
          </Button>,
          forceable && (
            <Button key="force" danger loading={forcing} onClick={confirmForce}>
              {t('configCheck.forceApply')}
            </Button>
          ),
        ]}
      >
        <p className="config-check-lead">
          {t(forceable ? 'configCheck.lead' : 'configCheck.leadMustFix')}
        </p>
        <ul className="config-check-list">
          {(problems ?? []).map((problem, index) => (
            <li key={index}>
              <Tag color={SOURCE_COLORS[problem.source] ?? 'default'}>
                {t(`configCheck.source.${problem.source}`, { defaultValue: problem.source })}
              </Tag>
              <pre>{problem.message}</pre>
            </li>
          ))}
        </ul>
      </Modal>
    </>
  );

  return { run, holder };
}
