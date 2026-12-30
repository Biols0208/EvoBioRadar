// Web integration for EvoBioRadar V5.0: sidebar section and mobile /more tool links.
import { defineWebModule } from "@aihot/web/modules";
import { L } from "@aihot/web/lib/i18n";
import { IconBookmark, IconChart, IconCheck, IconCode, IconGrid, IconHistory, IconSparkles, IconTrendUp, IconUsers } from "@aihot/web/components/icons";

export const evobioWebModule = defineWebModule({
  name: "evobio",
  sidebarSections: [
    {
      sectionKey: "reading",
      section: L("日常阅读", "Daily"),
      items: [
        { to: "/trends", label: L("趋势", "Trends"), icon: IconTrendUp },
        { to: "/my-research", label: L("我的研究", "My Research"), icon: IconSparkles },
        { to: "/clips", label: L("剪藏收集箱", "Clips"), icon: IconBookmark },
      ],
    },
    {
      sectionKey: "discover",
      section: L("专题与脉络", "Research"),
      items: [
        { to: "/labs", label: L("大佬 PI 追踪", "Top PIs"), icon: IconUsers },
      ],
    },
    {
      sectionKey: "toolbox",
      section: L("科研工具箱", "Toolbox"),
      items: [
        { to: "/software", label: L("软件追踪", "Software"), icon: IconCode },
        { to: "/datasets", label: L("数据资源", "Datasets"), icon: IconGrid },
        { to: "/versions", label: L("文献版本", "Versions"), icon: IconHistory },
        { to: "/archive", label: L("归档中心", "Archive"), icon: IconGrid },
        { to: "/calibration", label: L("反馈校准", "Calibration"), icon: IconCheck },
        { to: "/console", label: L("运维控制台", "Console"), icon: IconChart },
      ],
    },
  ],
  tools: [
    { to: "/trends", label: L("科研趋势", "Trends"), icon: <IconTrendUp size={18} /> },
    { to: "/labs", label: L("大佬 PI 追踪", "Top PIs"), icon: <IconUsers size={18} /> },
    { to: "/my-research", label: L("我的研究", "My Research"), icon: <IconSparkles size={18} /> },
    { to: "/clips", label: L("剪藏收集箱", "Clips"), icon: <IconBookmark size={18} /> },
    { to: "/software", label: L("软件追踪", "Software"), icon: <IconCode size={18} /> },
    { to: "/datasets", label: L("数据资源", "Datasets"), icon: <IconGrid size={18} /> },
    { to: "/versions", label: L("文献版本", "Versions"), icon: <IconHistory size={18} /> },
    { to: "/archive", label: L("归档中心", "Archive"), icon: <IconGrid size={18} /> },
    { to: "/calibration", label: L("反馈校准", "Calibration"), icon: <IconCheck size={18} /> },
    { to: "/console", label: L("运维控制台", "Console"), icon: <IconChart size={18} /> },
  ],
});
