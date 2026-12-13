import { TriggerTarget } from "@/wab/client/components/widgets/TriggerAnchor";
import AnonymousIcon from "@/wab/client/plasmic/plasmic_kit_icons/icons/PlasmicIcon__UserSvg";
import { ApiUser } from "@/wab/shared/ApiSchema";
import { fullNameAndEmail } from "@/wab/shared/ApiSchemaUtil";
import { simpleHash } from "@/wab/shared/common";
import { Side } from "@/wab/shared/geom";
import { Chroma } from "@/wab/shared/utils/color-utils";
import { Tooltip } from "antd";
import classNames from "classnames";
import * as React from "react";
import { CSSProperties, ReactNode } from "react";

type AvatarSize = "small";

interface RawAvatarProps {
  name?: string;
  imgUrl?: string;
  children?: ReactNode;
  highlight?: boolean;
  initials?: string;
  className?: string;
  style?: CSSProperties;
  tooltipPlacement?: Side;
  size?: AvatarSize;
  onClick?: () => void;
  showToolTip?: boolean;
}

export function RawAvatar({
  imgUrl,
  name,
  children,
  className,
  style,
  tooltipPlacement = "bottom",
  initials = "?",
  highlight = false,
  size,
  onClick,
  showToolTip = true,
}: RawAvatarProps) {
  const [failedImgUrl, setFailedImgUrl] = React.useState<string | undefined>(
    undefined,
  );
  const activeImgUrl =
    imgUrl && failedImgUrl !== imgUrl ? imgUrl : undefined;
  const showInitials = !children && !activeImgUrl;
  const AvatarContent = (
    <div
      className={classNames(
        {
          Avatar: true,
          Avatar__Small: size === "small",
          Avatar__Highlight: highlight,
        },
        className,
      )}
      style={{
        background: showInitials
          ? Chroma.hsl(simpleHash(name || "???") % 360, 0.8, 0.35).hex()
          : undefined,
        ...style,
      }}
      onClick={onClick}
    >
      {children}
      {activeImgUrl && (
        <img
          src={activeImgUrl}
          alt={name || initials}
          className={"Avatar__Img"}
          onError={() => setFailedImgUrl(activeImgUrl)}
        />
      )}
      {showInitials && initials}
    </div>
  );
  return showToolTip ? (
    <Tooltip title={name} placement={tooltipPlacement}>
      <TriggerTarget>{AvatarContent}</TriggerTarget>
    </Tooltip>
  ) : (
    AvatarContent
  );
}

interface AvatarProps {
  user: Pick<ApiUser, "displayName" | "email"> &
    Partial<Pick<ApiUser, "avatarUrl">>;
  className?: string;
  style?: CSSProperties;
  tooltipPlacement?: Side;
  size?: AvatarSize;
  onClick?: () => void;
  showToolTip?: boolean;
}

export function Avatar({
  user,
  className,
  style,
  tooltipPlacement,
  size,
  onClick,
  showToolTip = true,
}: AvatarProps) {
  return (
    <RawAvatar
      className={className}
      name={fullNameAndEmail(user)}
      imgUrl={user.avatarUrl || undefined}
      initials={(user.displayName || user.email).slice(0, 2).toUpperCase()}
      size={size}
      style={style}
      tooltipPlacement={tooltipPlacement}
      onClick={onClick}
      showToolTip={showToolTip}
    />
  );
}

export function AnonymousAvatar({
  className,
  style,
  tooltipPlacement,
  size,
  onClick,
}: Omit<AvatarProps, "user">) {
  return (
    <RawAvatar
      className={className}
      name={"Anonymous"}
      initials={"?"}
      size={size}
      style={style}
      tooltipPlacement={tooltipPlacement}
      onClick={onClick}
    >
      <AnonymousIcon className={"Avatar__Img"} />
    </RawAvatar>
  );
}

interface MoreUsersAvatarProps extends Omit<AvatarProps, "user"> {
  number?: number;
}

export function MoreUsersAvatar({
  className,
  number,
  style,
  tooltipPlacement,
  size,
}: MoreUsersAvatarProps) {
  return (
    <RawAvatar
      className={className}
      name={`+ ${number} users`}
      initials={`+${number}`}
      size={size}
      style={style}
      tooltipPlacement={tooltipPlacement}
    >
      <span style={{ fontSize: 8 }}>+{number}</span>
    </RawAvatar>
  );
}

export interface AvatarGalleryProps {
  users: ApiUser[];
}

export function AvatarGallery({ users }: AvatarGalleryProps) {
  return (
    <div className={"AvatarGallery"}>
      {users.map((user) => (
        <Avatar key={user.id} user={user} />
      ))}
    </div>
  );
}
