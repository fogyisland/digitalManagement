/**
 * 夹具：人读的是租户的名字，不是它的编号——这条规则要真的咬人。
 *
 * 一条再也不报错的规则，看起来和一条正常的规则一模一样。所以下面几个夹具把
 * 两个方向都钉住：
 *
 *   - `good` —— 从名册查名字，取不到时说了：没有问题；
 *   - `raw-id` —— 直接把 id 印出来：一条问题；
 *   - `silent` —— 查了名册，取不到时一个字不说：一条问题；
 *   - `recorded` —— 从记录本身读当时的名字：没有问题。
 *
 * 而且夹具逐条点名**该说的是哪一句**。
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { findTenantNameProblems } from './tenant-name.js';

/**
 * 一个夹具一个条目：它应该报几条问题，每一条该说的是哪一句话，以及为什么。
 */
export const TENANT_NAME_CASES = [
  {
    name: 'good',
    expected: [],
    why: 'the page reads the registry, renders the name, and says when the read failed',
  },
  {
    name: 'raw-id',
    expected: ['the tenant is shown as a raw id'],
    why: 'the page prints the id where a name belongs',
  },
  {
    name: 'silent',
    expected: ['nothing says when it failed to load'],
    why: 'the registry is read but its failure is dropped on the floor',
  },
  {
    name: 'recorded',
    expected: [],
    why: 'the page reads the name the record carries, so no registry is needed',
  },
];

/**
 * 页面那一半。
 *
 * @param {string} name
 * @returns {string}
 */
function pageSource(name) {
  if (name === 'raw-id') {
    return `
export default function Accounts(): JSX.Element {
  const columns = [
    {
      title: 'tenant',
      dataIndex: 'tenant_id',
      render: (value: string) => <span>{value}</span>,
    },
  ];
  void columns;
  return <div />;
}
`;
  }
  if (name === 'silent') {
    return `
export default function Accounts(): JSX.Element {
  const [tenants, setTenants] = useState<Tenant[]>([]);
  useEffect(() => {
    void (async () => {
      try {
        const response = await tenantsApi.list();
        setTenants(response.items);
      } catch (e: unknown) {
        void e;
      }
    })();
  }, []);
  const tenantName = (id: string): string => {
    const found = tenants.find((tenant) => tenant.id === id);
    return found ? found.name : id;
  };
  const columns = [
    {
      title: 'tenant',
      dataIndex: 'tenant_id',
      render: (value: string) => <span>{tenantName(value)}</span>,
    },
  ];
  void columns;
  return <div />;
}
`;
  }
  if (name === 'recorded') {
    return `
export default function Audit(): JSX.Element {
  const describe = (entry: PlatformAuditEntry): string => {
    let details: Record<string, unknown> = {};
    try {
      details = JSON.parse(entry.details || '{}') as Record<string, unknown>;
    } catch {
      return entry.details ?? '';
    }
    return String(details.tenant_name ?? '');
  };
  void describe;
  return <div />;
}
`;
  }
  return `
export default function Accounts(): JSX.Element {
  const [tenants, setTenants] = useState<Tenant[]>([]);
  const [tenantsFailed, setTenantsFailed] = useState(false);
  useEffect(() => {
    void (async () => {
      try {
        const response = await tenantsApi.list();
        setTenants(response.items);
        setTenantsFailed(false);
      } catch (e: unknown) {
        setTenantsFailed(true);
        message.error(describeError(e, 'failed to read the tenant list'));
      }
    })();
  }, [message]);
  const tenantName = (id: string): string => {
    const found = tenants.find((tenant) => tenant.id === id);
    if (found) return found.name;
    return tenantsFailed ? 'the name could not be read' : id;
  };
  const columns = [
    {
      title: 'tenant',
      dataIndex: 'tenant_id',
      render: (value: string) => <span>{tenantName(value)}</span>,
    },
  ];
  void columns;
  return <div />;
}
`;
}

/**
 * 把一个夹具搭成一个小仓库。
 *
 * @param {string} name
 * @returns {string} the root of the throw-away tree
 */
function buildFixture(name) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), `dam-tenant-name-${name}-`));
  const pageDir = path.join(root, 'src', 'client', 'pages', 'platform');
  fs.mkdirSync(pageDir, { recursive: true });
  fs.writeFileSync(path.join(pageDir, 'Accounts.tsx'), pageSource(name), 'utf8');
  return root;
}

/**
 * 跑一遍夹具，把行为不对的那些说出来。
 *
 * @returns {string[]} one line per mismatch, empty when the rule holds
 */
export function findTenantNameFixtureProblems() {
  const problems = [];
  for (const testCase of TENANT_NAME_CASES) {
    const root = buildFixture(testCase.name);
    try {
      const found = findTenantNameProblems({
        repoRoot: root,
        files: ['src/client/pages/platform/Accounts.tsx'],
      });

      if (found.length !== testCase.expected.length) {
        problems.push(
          `${testCase.name} — expected ${testCase.expected.length} problem(s) because ${testCase.why}, ` +
            `got ${found.length}`,
        );
        for (const line of found) problems.push(`  ${testCase.name}: ${line}`);
        continue;
      }

      testCase.expected.forEach((wanted, index) => {
        if (!found[index].includes(wanted)) {
          problems.push(
            `${testCase.name} — problem #${index + 1} should say "${wanted}", but it says: ${found[index]}`,
          );
        }
      });
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  }
  return problems;
}
