/**
 * Setup wizard — the shell.
 *
 * Three pages behind one route: the database, the platform administrator,
 * and the confirmation. There is no boot-time token to copy from the
 * console: the wizard is a normal three-page setup flow. The backend keeps
 * it open only while the instance is uninitialized and closes it when the
 * seed step writes the signing key.
 *
 * The wizard also has to survive a reload. `GET /api/init/status` reports
 * how far the installation got, and the wizard opens on the first step the
 * backend has not finished (`stepFromStatus`). A page reached this way has
 * no collected values — they belonged to the previous session — so the
 * pages below accept them as `null` and say so rather than refusing to
 * render.
 */
import { useEffect, useState } from 'react';
import { Alert, Button, Spin, Steps } from 'antd';
import { useNavigate } from 'react-router-dom';
import InitDatabase from './InitDatabase';
import InitAdmin from './InitAdmin';
import InitSeed from './InitSeed';
import { describeInitError, initApi } from './initApi';
import { stepFromStatus } from './initSteps';
import type { InitStep } from './initSteps';
import type { AdminInput, DatabaseInput } from './initApi';
import { PageHeader, Panel } from '@/components/ui';
import { tokens } from '@/theme/tokens';

/** Which page is showing. */
type Step = InitStep;

export default function InitWizard(): JSX.Element {
  const [checking, setChecking] = useState(true);
  const [alreadyInitialized, setAlreadyInitialized] = useState(false);
  const [checkError, setCheckError] = useState<string | null>(null);
  const [step, setStep] = useState<Step>(0);
  const [resumed, setResumed] = useState(false);
  const [database, setDatabase] = useState<DatabaseInput | null>(null);
  const [admin, setAdmin] = useState<AdminInput | null>(null);
  const navigate = useNavigate();

  // Ask the backend where the installation stands. This endpoint stays open
  // so the page can decide whether to show the wizard at all.
  useEffect(() => {
    let cancelled = false;
    initApi
      .status()
      .then((status) => {
        if (cancelled) return;
        setAlreadyInitialized(status.initialized);
        const resumeAt = stepFromStatus(status.steps);
        setStep(resumeAt);
        setResumed(resumeAt > 0);
      })
      .catch((err: unknown) => {
        if (!cancelled) setCheckError(describeInitError(err));
      })
      .finally(() => {
        if (!cancelled) setChecking(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  if (checking) {
    return (
      <div
        style={{
          minHeight: '100vh',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          padding: tokens.space[5],
        }}
      >
        <Spin size="large" tip="正在检查安装状态…" />
      </div>
    );
  }

  return (
    <div
      style={{
        minHeight: '100vh',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: `${tokens.space[6]} ${tokens.space[4]}`,
      }}
    >
      <div style={{ width: '100%', maxWidth: 680 }}>
        <PageHeader
          title="初始化 DAM"
          subtitle="三步把空数据库变成一个可以登录的实例。"
        />

        <Panel style={{ marginTop: tokens.space[5] }}>
          {checkError ? (
            <Alert
              type="error"
              showIcon
              style={{ marginTop: tokens.space[4] }}
              message="无法读取安装状态"
              description={checkError}
            />
          ) : null}

          {alreadyInitialized ? (
            <Alert
              type="info"
              showIcon
              style={{ marginTop: tokens.space[4] }}
              message="这个实例已经初始化过了"
              description={
                <p style={{ marginBottom: 0 }}>
                  初始化接口已关闭。请直接
                  <Button type="link" onClick={() => navigate('/login')} style={{ padding: 0 }}>
                    进入系统
                  </Button>
                  。
                </p>
              }
            />
          ) : null}

          {!alreadyInitialized ? (
            <>
              {resumed ? (
                <Alert
                  type="info"
                  showIcon
                  style={{ marginTop: tokens.space[5] }}
                  message="从上次停下的地方继续"
                  description="后端报告前面的步骤已经完成，向导直接打开在尚未完成的那一页。"
                />
              ) : null}

              <Steps
                current={step}
                style={{ marginTop: tokens.space[5], marginBottom: tokens.space[5] }}
                items={[
                  { title: '数据库' },
                  { title: '平台管理员' },
                  { title: '写入配置' },
                ]}
              />

              {step === 0 ? (
                <InitDatabase
                  onDone={(values) => {
                    setDatabase(values);
                    setResumed(false);
                    setStep(1);
                  }}
                />
              ) : null}

              {step === 1 ? (
                <InitAdmin
                  onBack={() => setStep(0)}
                  onDone={(values) => {
                    setAdmin(values);
                    setResumed(false);
                    setStep(2);
                  }}
                />
              ) : null}

              {step === 2 ? (
                <InitSeed
                  database={database}
                  admin={admin}
                  onBack={() => setStep(1)}
                  onFinished={() => navigate('/login')}
                />
              ) : null}
            </>
          ) : null}
        </Panel>
      </div>
    </div>
  );
}
