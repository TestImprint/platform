import type { ReactNode } from "react";
import Icon from "./navbar/Icon";
import "./workspace-page.css";

type Props = {
  title: string;
  guide?: string;
  guideLabel?: string;
  actions?: ReactNode;
  className?: string;
  children: ReactNode;
};

export default function WorkspacePage({
  title,
  guide,
  guideLabel = "Read guide",
  actions,
  className = "",
  children,
}: Props) {
  return (
    <div className={"work-page " + className}>
      <header className="work-head">
        <h1 className="font-display">{title}</h1>
        {actions}
        {guide && (
          <a href={"/docs/" + guide}>
            <Icon name="doc" />
            {guideLabel}
          </a>
        )}
      </header>
      {children}
    </div>
  );
}
