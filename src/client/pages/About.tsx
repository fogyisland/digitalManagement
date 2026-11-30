/**
 * About page — the people behind the platform and how to do business with us.
 *
 * The personal details are deliberately placeholders: the operator replaces
 * the bracketed values with their own name, title and contact information.
 * The structure is complete so no code change is needed to make it real.
 */
import { Button, Typography } from 'antd';
import {
  ApiOutlined,
  ArrowLeftOutlined,
  BankOutlined,
  CloudServerOutlined,
  CodeOutlined,
  DeploymentUnitOutlined,
  GithubOutlined,
  MailOutlined,
  SafetyCertificateOutlined,
  TeamOutlined,
  UserOutlined,
} from '@ant-design/icons';
import { Link } from 'react-router-dom';
import { ProductLogo, ThemeToggle } from '@/components/ui';
import { tokens } from '@/theme/tokens';

const { Title, Paragraph, Text } = Typography;

// Read the palette at render time — a module constant would keep the dark
// colours after the reader switches theme without a reload.
const panelStyle = (): React.CSSProperties => ({
  borderRadius: tokens.radius.lg,
  border: `1px solid ${tokens.color.border}`,
  background: tokens.color.panel,
  padding: tokens.space[5],
});

const muted = () => ({
  color: tokens.color.textMuted,
  lineHeight: 1.8,
});

/** Replace every bracketed placeholder with real information. */
const PROFILE = [
  { label: '姓名', value: '【你的姓名】' },
  { label: '职位', value: '【你的职位，例如：创始人 / 技术负责人】' },
  { label: '公司 / 团队', value: '【公司或团队名称】' },
  { label: '邮箱', value: '【your@email.com】' },
  { label: '网站', value: '【https://your-site.example】' },
];

/** Factual project information — kept in one place so it is easy to update. */
const REPOSITORY_URL = 'https://github.com/fogyisland/digitalManagement.git';

const PROJECT_FACTS = [
  { label: '项目名称', value: '数字资产管理系统（Digital Asset Management / DAM）' },
  { label: '当前版本', value: '1.0.0' },
  { label: '开源许可证', value: 'MIT' },
  { label: '代码仓库', value: REPOSITORY_URL },
  { label: '默认端口', value: '8000（一个进程同时提供 API、管理界面与静态资源）' },
  { label: '数据存储', value: 'MySQL 8.0（5.7+ 可用）+ 本地文件目录 storage/' },
];

const PROJECT_FEATURES = [
  { title: '资产库', detail: '图片（JPG/PNG/WebP/GIF/SVG/BMP/TIFF）与视频（MP4/MOV/WebM/MKV/AVI/M4V）统一管理，支持分类、标签、搜索与回收站。' },
  { title: '多种导入方式', detail: '单次多文件、大文件分片上传、外部 URL 导入；外部 URL 带 SSRF 防护。' },
  { title: '媒体处理', detail: '自动缩略图、WebP 预览、视频封面、EXIF 提取与原始元数据归档。' },
  { title: '双轨认证', detail: '管理 API 使用 JWT；外部投递使用细粒度 API Key（read / upload / write / delete / *）。' },
  { title: 'MCP 接入', detail: '每个账号可申请 MCP 令牌，经管理员审批后供 AI 客户端调用，令牌可反查绑定账号。' },
  { title: '多租户与审批', detail: '租户自助注册、邮件通知、平台管理员审批；租户内用户与 MCP 令牌均有分级审批。' },
  { title: 'Webhook', detail: '资产变更实时通知，HMAC 签名校验、失败重试与投递日志。' },
  { title: '三态删除', detail: '软删除 → 回收站 → 永久删除，支持复原与彻底清理。' },
  { title: '平台控制台', detail: '跨租户总览、账号目录、审计、请求日志、流量报告与平台设置。' },
  { title: '单端口部署', detail: '一个 Node 进程托管前后端，支持本地脚本、Docker Compose、发布包与 Nginx/Caddy 反向代理。' },
];

const TECH_STACK = [
  '后端：Node.js 22 LTS+ · Express 4 · mysql2 · sharp · multer · jsonwebtoken · bcryptjs',
  '前端：React 18 · TypeScript 5 · Vite 6 · Ant Design 5 · Zustand · React Router',
  '数据库：MySQL 8.0（5.7+），启动时幂等迁移，表与索引自动补齐',
  '集成：Model Context Protocol SDK、Webhook、ComfyUI 自定义节点（Python 标准库）',
];

const DOC_LINKS = [
  { label: 'Swagger UI', path: '/docs' },
  { label: 'ReDoc', path: '/redoc' },
  { label: 'OpenAPI 规范', path: '/openapi.json' },
];

export default function About(): JSX.Element {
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
          maxWidth: 960,
          margin: '0 auto',
          padding: `${tokens.space[4]} ${tokens.space[5]}`,
          borderBottom: `1px solid ${tokens.color.border}`,
          display: 'flex',
          alignItems: 'center',
          gap: tokens.space[3],
        }}
      >
        <Link to="/" style={{ color: tokens.color.accent, fontSize: tokens.fontSize.sm }}>
          <ArrowLeftOutlined /> 返回首页
        </Link>
        <div style={{ flex: 1 }} />
        <ThemeToggle />
        <Text style={{ color: tokens.color.textMuted, fontSize: tokens.fontSize.sm }}>
          关于我们
        </Text>
      </header>

      <main style={{ position: 'relative', maxWidth: 960, margin: '0 auto', padding: tokens.space[5] }}>
        <section style={{ textAlign: 'center', padding: `${tokens.space[6]} 0 ${tokens.space[4]}` }}>
          <div
            aria-hidden
            style={{
              width: 72,
              height: 72,
              margin: `0 auto ${tokens.space[3]}`,
              borderRadius: '50%',
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              background: tokens.color.accentSoft,
              border: `1px solid ${tokens.color.border}`,
              color: tokens.color.accent,
              fontSize: 30,
            }}
          >
            <UserOutlined />
          </div>
          <Title level={2} style={{ margin: 0, color: tokens.color.text }}>
            关于我们
          </Title>
          <Paragraph style={{ ...muted, maxWidth: 620, margin: `${tokens.space[3]} auto 0` }}>
            这里是你的个人介绍与商务合作说明。当前内容为默认模板，方括号里的信息请替换成你自己的真实资料。
          </Paragraph>
        </section>

        <section style={panelStyle()}>
          <div style={{ marginBottom: tokens.space[4] }}>
            <ProductLogo wordmark size={44} />
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: tokens.space[2], marginBottom: tokens.space[3] }}>
            <CodeOutlined style={{ color: tokens.color.accent }} />
            <Title level={4} style={{ margin: 0, color: tokens.color.text }}>
              项目介绍
            </Title>
          </div>
          <Paragraph style={muted()}>
            DAM 是一套可私有化部署的数字资产管理系统：把图片、视频与生成产物集中管理，
            再通过 RESTful API、API Key 与 MCP 令牌安全投递给外部系统和 AI 客户端。
            平台层负责租户与权限，租户层负责资产与日常协作，一个进程即可运行全部服务。
          </Paragraph>

          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))',
              gap: tokens.space[3],
              marginTop: tokens.space[4],
            }}
          >
            {PROJECT_FACTS.map((fact) => (
              <div
                key={fact.label}
                style={{
                  padding: tokens.space[3],
                  borderRadius: tokens.radius.md,
                  border: `1px solid ${tokens.color.border}`,
                  background: tokens.color.surfaceSunken,
                }}
              >
                <Text style={{ ...muted(), fontSize: tokens.fontSize.xs }}>{fact.label}</Text>
                <div style={{ color: tokens.color.text, marginTop: tokens.space[1], wordBreak: 'break-all' }}>
                  {fact.label === '代码仓库' ? (
                    <a href={fact.value} target="_blank" rel="noreferrer" style={{ color: tokens.color.accent }}>
                      {fact.value}
                    </a>
                  ) : (
                    fact.value
                  )}
                </div>
              </div>
            ))}
          </div>

          <div style={{ marginTop: tokens.space[4] }}>
            <Text style={{ color: tokens.color.text, fontWeight: tokens.fontWeight.medium }}>
              获取源码
            </Text>
            <div
              style={{
                marginTop: tokens.space[2],
                padding: tokens.space[3],
                borderRadius: tokens.radius.md,
                border: `1px solid ${tokens.color.border}`,
                background: tokens.color.surfaceSunken,
                fontFamily: tokens.font.mono,
                fontSize: tokens.fontSize.sm,
                color: tokens.color.text,
                wordBreak: 'break-all',
              }}
            >
              git clone {REPOSITORY_URL}
            </div>
            <div style={{ marginTop: tokens.space[2] }}>
              <a href={REPOSITORY_URL} target="_blank" rel="noreferrer" style={{ color: tokens.color.accent, fontSize: tokens.fontSize.sm }}>
                <GithubOutlined /> 在 GitHub 上查看仓库
              </a>
            </div>
          </div>
        </section>

        <section style={{ marginTop: tokens.space[4], ...panelStyle() }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: tokens.space[2], marginBottom: tokens.space[3] }}>
            <DeploymentUnitOutlined style={{ color: tokens.color.accent }} />
            <Title level={4} style={{ margin: 0, color: tokens.color.text }}>
              核心能力
            </Title>
          </div>
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))',
              gap: tokens.space[3],
            }}
          >
            {PROJECT_FEATURES.map((feature) => (
              <div
                key={feature.title}
                style={{
                  padding: tokens.space[3],
                  borderRadius: tokens.radius.md,
                  border: `1px solid ${tokens.color.border}`,
                  background: tokens.color.surfaceSunken,
                }}
              >
                <div style={{ color: tokens.color.text, fontWeight: tokens.fontWeight.medium }}>
                  {feature.title}
                </div>
                <Text style={{ ...muted(), fontSize: tokens.fontSize.sm }}>{feature.detail}</Text>
              </div>
            ))}
          </div>
        </section>

        <section style={{ marginTop: tokens.space[4], ...panelStyle() }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: tokens.space[2], marginBottom: tokens.space[3] }}>
            <CloudServerOutlined style={{ color: tokens.color.accent }} />
            <Title level={4} style={{ margin: 0, color: tokens.color.text }}>
              技术栈与部署
            </Title>
          </div>
          {TECH_STACK.map((line) => (
            <Paragraph key={line} style={{ ...muted(), marginTop: tokens.space[1] }}>
              {line}
            </Paragraph>
          ))}
          <div style={{ marginTop: tokens.space[3] }}>
            <Text style={{ color: tokens.color.text, fontWeight: tokens.fontWeight.medium }}>
              接口文档（实例启动后）
            </Text>
            <div style={{ display: 'flex', gap: tokens.space[4], flexWrap: 'wrap', marginTop: tokens.space[2] }}>
              {DOC_LINKS.map((doc) => (
                <a
                  key={doc.path}
                  href={doc.path}
                  style={{ color: tokens.color.accent, fontSize: tokens.fontSize.sm }}
                >
                  <ApiOutlined /> {doc.label}
                </a>
              ))}
            </div>
          </div>
          <div style={{ marginTop: tokens.space[3], display: 'flex', alignItems: 'center', gap: tokens.space[2] }}>
            <SafetyCertificateOutlined style={{ color: tokens.color.accent }} />
            <Text style={muted()}>
              部署方式：本地一键脚本、Docker Compose、发布包上传到裸服务器，或经 Nginx / Caddy 反向代理。
            </Text>
          </div>
        </section>

        <section style={{ marginTop: tokens.space[4], ...panelStyle() }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: tokens.space[2], marginBottom: tokens.space[4] }}>
            <UserOutlined style={{ color: tokens.color.accent }} />
            <Title level={4} style={{ margin: 0, color: tokens.color.text }}>
              个人介绍
            </Title>
          </div>
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))',
              gap: tokens.space[3],
            }}
          >
            {PROFILE.map((item) => (
              <div
                key={item.label}
                style={{
                  padding: tokens.space[3],
                  borderRadius: tokens.radius.md,
                  border: `1px solid ${tokens.color.border}`,
                  background: tokens.color.surfaceSunken,
                }}
              >
                <Text style={{ ...muted, fontSize: tokens.fontSize.xs }}>{item.label}</Text>
                <div style={{ color: tokens.color.text, marginTop: tokens.space[1] }}>{item.value}</div>
              </div>
            ))}
          </div>
          <div style={{ marginTop: tokens.space[4] }}>
            <Text style={{ color: tokens.color.text, fontWeight: tokens.fontWeight.medium }}>
              简介
            </Text>
            <Paragraph style={{ ...muted, marginTop: tokens.space[2] }}>
              【用一段话介绍你自己：你的背景、擅长的方向、为什么做这个产品，以及你想和什么样的伙伴合作。
              例如：长期从事数字资产与自动化工作流相关系统的设计与开发，关注把内容生产、资产归档与系统集成连成一条可追踪的链路。】
            </Paragraph>
          </div>
        </section>

        <section style={{ marginTop: tokens.space[4], ...panelStyle() }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: tokens.space[2], marginBottom: tokens.space[3] }}>
            <TeamOutlined style={{ color: tokens.color.accent }} />
            <Title level={4} style={{ margin: 0, color: tokens.color.text }}>
              我能提供什么
            </Title>
          </div>
          <Paragraph style={muted()}>
            架构咨询与方案设计、系统部署与集成、ComfyUI / MCP 工作流接入、定制开发与长期维护。
            如果你有具体的落地场景，欢迎直接联系，我们可以一起把流程拆开来看。
          </Paragraph>
        </section>

        <section style={{ marginTop: tokens.space[4], ...panelStyle() }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: tokens.space[2], marginBottom: tokens.space[3] }}>
            <MailOutlined style={{ color: tokens.color.accent }} />
            <Title level={4} style={{ margin: 0, color: tokens.color.text }}>
              商务合作
            </Title>
          </div>
          <Paragraph style={muted()}>
            邮箱：【business@example.com】 · 电话：【待填写】 · 微信 / 公众号：【待填写】
          </Paragraph>
          <div style={{ display: 'flex', gap: tokens.space[3], flexWrap: 'wrap', marginTop: tokens.space[3] }}>
            <Link to="/register">
              <Button type="primary" icon={<BankOutlined />}>
                申请试用租户
              </Button>
            </Link>
            <Link to="/">
              <Button icon={<CodeOutlined />}>了解产品</Button>
            </Link>
          </div>
        </section>

        <div style={{ textAlign: 'center', marginTop: tokens.space[5], color: tokens.color.textMuted, fontSize: tokens.fontSize.sm }}>
          数字资产管理系统 · Digital Asset Management
        </div>
      </main>
    </div>
  );
}
