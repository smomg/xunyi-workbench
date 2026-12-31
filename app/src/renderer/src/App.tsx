import { ProjectProvider } from './project-context'
import { ThemeProvider } from './theme'
import { AppStateProvider } from './state/app-state'
import { TasksProvider } from './state/tasks'
import Shell from './Shell'

/**
 * 应用入口：四类全局状态边界（UI-15 §16 / 讨论20 R-021）。
 *
 *   ThemeProvider    全局主题（应用级偏好）
 *   ProjectProvider  当前项目（当前项目 ID / 路径 / 集）
 *   AppStateProvider 应用状态 + 项目状态 + 全局通知
 *   TasksProvider    后台任务状态（由任务服务维护，页面只订阅）
 *   Shell            UI-01 外壳
 *
 * 旧「整屏项目列表」已由新外壳里的「我的项目」页取代。
 */
export default function App(): React.JSX.Element {
  return (
    <ThemeProvider>
      <ProjectProvider>
        <AppStateProvider>
          <TasksProvider>
            <Shell />
          </TasksProvider>
        </AppStateProvider>
      </ProjectProvider>
    </ThemeProvider>
  )
}
