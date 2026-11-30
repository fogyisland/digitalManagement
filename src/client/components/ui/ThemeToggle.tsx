import { App, Button, Tooltip } from 'antd';
import { MoonOutlined, SunOutlined } from '@ant-design/icons';
import { useThemeStore } from '@/stores/themeStore';

/**
 * Day/night switch. The store applies the palette synchronously before React
 * re-renders, so every inline style and AntD component follows the choice.
 */
export default function ThemeToggle(): JSX.Element {
  const mode = useThemeStore((s) => s.mode);
  const toggle = useThemeStore((s) => s.toggle);
  const { message } = App.useApp();
  const toLight = mode === 'dark';

  const onClick = (): void => {
    toggle();
    message.success(toLight ? '已切换到浅色模式' : '已切换到深色模式');
  };

  return (
    <Tooltip title={toLight ? '切换到浅色模式' : '切换到深色模式'}>
      <Button
        type="text"
        aria-label={toLight ? '切换到浅色模式' : '切换到深色模式'}
        icon={toLight ? <SunOutlined /> : <MoonOutlined />}
        onClick={onClick}
      />
    </Tooltip>
  );
}
