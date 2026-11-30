/**
 * Public landing page.
 *
 * The front door of the instance: what the project is, what it can do, and
 * how to get in touch. It is deliberately outside every auth guard — an
 * operator evaluating the platform has no account yet. The application now
 * lives under /app; this page owns /.
 *
 * All copy is Chinese and all visuals come from the design tokens, so the
 * page can be re-skinned from one place. Business information is a sensible
 * default template with clearly marked placeholders for the operator to
 * replace.
 */
import { Button, Typography } from 'antd';
import {
  ApiOutlined,
  AppstoreOutlined,
  ArrowRightOutlined,
  BankOutlined,
  CheckCircleOutlined,
  CloudUploadOutlined,
  CodeOutlined,
  DeploymentUnitOutlined,
  MailOutlined,
  SafetyCertificateOutlined,
  VideoCameraOutlined,
} from '@ant-design/icons';
import { Link } from 'react-router-dom';
import { ThemeToggle } from '@/components/ui';
import { tokens } from '@/theme/tokens';

const { Title, Paragraph, Text } = Typography;

/** What the platform actually does, stated in one line each. */
const FEATURES = [
  {
    icon: <AppstoreOutlined />,
    title: '统一资产库',
    detail: '图片、视频与生成产物集中管理，分类、标签、搜索与回收站一应俱全。',
  },
  {
    icon: <CloudUploadOutlined />,
    title: '多种导入方式',
    detail: '单次多文件、大文件分片、外部 URL 与 ComfyUI 产物推送，按需选择。',
  },
  {
    icon: <ApiOutlined />,
    title: 'API 与 MCP 接入',
    detail: '细粒度 API Key 与按账号签发的 MCP 令牌，让外部系统和 AI 客户端安全调用资产。',
  },
  {
    icon: <VideoCameraOutlined />,
    title: '媒体处理',
    detail: '自动缩略图、WebP 预览、视频封面与原始元数据提取，列表页即刻可用。',
  },
  {
    icon: <SafetyCertificateOutlined />,
    title: '审批与租户隔离',
    detail: '租户注册、API 访问与 MCP 令牌均可走审批流程；每个租户的数据彼此隔离。',
  },
  {
    icon: <DeploymentUnitOutlined />,
    title: '单端口私有部署',
    detail: '一个 Node 进程同时提供 API、管理界面与静态文件，落库 MySQL，文件存本地。',
  },
];

/** Default business template — replace the bracketed values with real ones. */
const SERVICES = [
  { title: '数字资产管理咨询', detail: '梳理资产分类、命名与权限模型，制定落地规范。' },
  { title: '系统集成与 API 对接', detail: '把资产库接入现有业务系统、渲染农场与自动化流水线。' },
  { title: 'AI 工作流落地', detail: 'ComfyUI 节点与 MCP 接入，把生成产物自动归档并反向追踪。' },
  { title: '私有化部署与运维', detail: '单机或容器部署、反向代理、备份与上线自检。' },
];

// These are functions, not module constants: the palette is swapped at
// runtime, so a constant would freeze the dark colours until a page reload.
const panelStyle = (): React.CSSProperties => ({
  borderRadius: tokens.radius.lg,
  border: `1px solid ${tokens.color.border}`,
  background: tokens.color.panel,
  padding: tokens.space[5],
});

const sectionTitle = () => ({
  color: tokens.color.text,
  fontWeight: tokens.fontWeight.semibold,
});

const muted = () => ({
  color: tokens.color.textMuted,
  lineHeight: 1.8,
});

export default function Landing(): JSX.Element {
  return (
    <div style={{ minHeight: '100vh', background: tokens.color.bg, color: tokens.color.text }}>
      <div
        aria-hidden
        style={{
          position: 'fixed',
          inset: 0,
          pointerEvents: 'none',
          background: `radial-gradient(60% 38% at 50% 0%, ${tokens.color.accentSoft}, transparent 70%)`,
        }}
      />

      <header
        style={{
          position: 'relative',
          display: 'flex',
          alignItems: 'center',
          gap: tokens.space[4],
          flexWrap: 'wrap',
          maxWidth: 1120,
          margin: '0 auto',
          padding: `${tokens.space[4]} ${tokens.space[5]}`,
          borderBottom: `1px solid ${tokens.color.border}`,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: tokens.space[2] }}>
          <div
            aria-hidden
            style={{
              width: 34,
              height: 34,
              borderRadius: tokens.radius.md,
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              background: `linear-gradient(135deg, ${tokens.color.accent} 0%, ${tokens.color.comfyui} 100%)`,
              color: tokens.color.onAccent,
              fontWeight: tokens.fontWeight.bold,
            }}
          >
            D
          </div>
          <Text style={{ color: tokens.color.text, fontWeight: tokens.fontWeight.semibold }}>
            数字资产管理系统
          </Text>
        </div>
        <div style={{ flex: 1 }} />
        <nav style={{ display: 'flex', alignItems: 'center', gap: tokens.space[4], flexWrap: 'wrap' }}>
          <ThemeToggle />
          <a href="#features" style={{ color: tokens.color.textMuted, fontSize: tokens.fontSize.sm }}>
            产品能力
          </a>
          <Link to="/about" style={{ color: tokens.color.textMuted, fontSize: tokens.fontSize.sm }}>
            关于我们
          </Link>
          <Link to="/register" style={{ color: tokens.color.textMuted, fontSize: tokens.fontSize.sm }}>
            申请租户
          </Link>
          <Link to="/login" style={{ color: tokens.color.accent, fontSize: tokens.fontSize.sm }}>
            登录 <ArrowRightOutlined />
          </Link>
        </nav>
      </header>

      <main
        style={{
          position: 'relative',
          maxWidth: 1120,
          margin: '0 auto',
          padding: `${tokens.space[6]} ${tokens.space[5]}`,
        }}
      >
        <section style={{ textAlign: 'center', padding: `${tokens.space[6]} 0` }}>
          <Text
            style={{
              display: 'inline-block',
              padding: `${tokens.space[1]} ${tokens.space[3]}`,
              borderRadius: tokens.radius.md,
              background: tokens.color.accentSoft,
              color: tokens.color.accent,
              fontSize: tokens.fontSize.xs,
              letterSpacing: '0.08em',
            }}
          >
            数字资产管理 · API 投递 · AI 接入
          </Text>
          <Title level={1} style={{ margin: `${tokens.space[4]} 0 ${tokens.space[3]}`, fontSize: tokens.fontSize['3xl'] }}>
            让图片与视频资产，成为可被系统调用的能力
          </Title>
          <Paragraph
            style={{
              color: tokens.color.text,
              lineHeight: 1.8,
              maxWidth: 680,
              margin: '0 auto',
              fontSize: tokens.fontSize.md,
            }}
          >
            一站式管理图片、视频与生成产物，通过 RESTful API、API Key 与 MCP 令牌把资产安全投递给外部系统。
            多租户隔离、分级审批、签名文件链接与 Webhook 通知，开箱即用。
          </Paragraph>
          <div
            style={{
              display: 'flex',
              justifyContent: 'center',
              gap: tokens.space[3],
              flexWrap: 'wrap',
              marginTop: tokens.space[5],
            }}
          >
            <Link to="/login">
              <Button type="primary" size="large" icon={<ArrowRightOutlined />}>
                进入系统
              </Button>
            </Link>
            <Link to="/register">
              <Button size="large">申请创建租户</Button>
            </Link>
            <Link to="/about">
              <Button type="link">了解我们与商务合作</Button>
            </Link>
          </div>
        </section>

        <section id="features" style={{ marginTop: tokens.space[6] }}>
          <Title level={3} style={sectionTitle()}>
            产品能力
          </Title>
          <Paragraph style={muted()}>从存储到分发，再到 AI 接入，一条链路打通。</Paragraph>
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))',
              gap: tokens.space[4],
              marginTop: tokens.space[4],
            }}
          >
            {FEATURES.map((feature) => (
              <div key={feature.title} style={panelStyle()}>
                <div style={{ color: tokens.color.accent, fontSize: tokens.fontSize.xl, marginBottom: tokens.space[2] }}>
                  {feature.icon}
                </div>
                <Title level={5} style={{ margin: `0 0 ${tokens.space[2]}`, color: tokens.color.text }}>
                  {feature.title}
                </Title>
                <Text style={muted()}>{feature.detail}</Text>
              </div>
            ))}
          </div>
        </section>

        <section style={{ marginTop: tokens.space[6], ...panelStyle(), borderColor: tokens.color.accent }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: tokens.space[2], marginBottom: tokens.space[3] }}>
            <BankOutlined style={{ color: tokens.color.accent }} />
            <Title level={3} style={{ ...sectionTitle(), margin: 0 }}>
              商务推广与合作
            </Title>
          </div>
          <Paragraph style={muted()}>
            我们提供数字资产管理平台的部署、集成与定制服务。以下内容为默认模板，联系人与联系方式请替换为你的真实信息。
          </Paragraph>
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))',
              gap: tokens.space[3],
              marginTop: tokens.space[4],
            }}
          >
            {SERVICES.map((service) => (
              <div
                key={service.title}
                style={{
                  padding: tokens.space[3],
                  borderRadius: tokens.radius.md,
                  border: `1px solid ${tokens.color.border}`,
                  background: tokens.color.surfaceSunken,
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: tokens.space[2] }}>
                  <CheckCircleOutlined style={{ color: tokens.color.success }} />
                  <Text style={{ color: tokens.color.text, fontWeight: tokens.fontWeight.medium }}>
                    {service.title}
                  </Text>
                </div>
                <Text style={{ ...muted(), fontSize: tokens.fontSize.sm }}>{service.detail}</Text>
              </div>
            ))}
          </div>
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: tokens.space[2],
              flexWrap: 'wrap',
              marginTop: tokens.space[4],
            }}
          >
            <MailOutlined style={{ color: tokens.color.accent }} />
            <Text style={muted()}>商务邮箱：【business@example.com】 · 电话：【待填写】 · 公司：【公司名称】</Text>
            <Link to="/about">
              <Button type="link">查看完整介绍</Button>
            </Link>
          </div>
        </section>

        <section style={{ marginTop: tokens.space[6], ...panelStyle() }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: tokens.space[2] }}>
            <CodeOutlined style={{ color: tokens.color.accent }} />
            <Title level={3} style={{ ...sectionTitle(), margin: 0 }}>
              技术栈
            </Title>
          </div>
          <Paragraph style={muted()}>
            后端 Node.js + Express + MySQL，前端 React + TypeScript + Ant Design。一个进程同时提供 API、界面与静态文件；
            图片处理使用 sharp，AI 客户端通过 MCP 协议接入。
          </Paragraph>
        </section>
      </main>

      <footer
        style={{
          position: 'relative',
          borderTop: `1px solid ${tokens.color.border}`,
          padding: `${tokens.space[4]} ${tokens.space[5]}`,
          textAlign: 'center',
          color: tokens.color.textMuted,
          fontSize: tokens.fontSize.sm,
        }}
      >
        <div>数字资产管理系统 · Digital Asset Management</div>
        <div style={{ marginTop: tokens.space[1] }}>
          <Link to="/about" style={{ color: tokens.color.textMuted }}>
            关于我们
          </Link>
          {' · '}
          <Link to="/login" style={{ color: tokens.color.textMuted }}>
            登录
          </Link>
          {' · '}
          <Link to="/register" style={{ color: tokens.color.textMuted }}>
            申请租户
          </Link>
        </div>
      </footer>
    </div>
  );
}
