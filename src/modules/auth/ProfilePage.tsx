import { useCurrentMember, useMemberPhotos } from "@/data/queries";
import { PageHeader } from "@/components/PageHeader";
import { ListRow, ListSection, ValueRow } from "@/components/List";
import { Avatar } from "@/components/Avatar";
import { ProfileRows } from "@/components/ProfileRows";
import { roleLabel } from "@/lib/roles";

/** Your profile as saved: read-only. Changes are made in Settings → Account. */
export function ProfilePage() {
  const { data: me } = useCurrentMember();
  const { data: photos } = useMemberPhotos();
  if (!me) return null;
  const { driveInterests, ...rest } = me.profile;
  const others = driveInterests
    .split(",")
    .map((d) => d.trim())
    .filter((d) => d && d !== me.drive.trim())
    .join(", ");

  return (
    <>
      <PageHeader title="Profile" />

      <section className="mb-8 flex flex-col items-center text-center">
        <Avatar name={me.fullName} size="xl" photo={photos?.[me.id]} />
        <p className="mt-3 text-title2 font-bold">{me.fullName}</p>
        <p className="text-subhead text-label-2">
          {roleLabel(me)} · {me.memberCode}
        </p>
        {me.portfolio.trim() && <p className="mt-0.5 text-subhead text-label-2">{me.portfolio}</p>}
      </section>

      <ListSection header="Drives">
        <ValueRow label="Main drive" value={me.drive || "Not chosen"} />
        <ValueRow label="Also interested in" value={others || "None"} />
      </ListSection>

      <ListSection header="Details" footer="Only you and the officers can see these details.">
        <ValueRow label="Member ID" value={me.memberCode} />
        <ValueRow label="Dues category" value={me.category === "executive" ? "Executive" : "Member"} />
        <ValueRow label="Phone" value={me.phone || "Not given"} />
        <ProfileRows profile={{ ...rest, driveInterests: "" }} />
      </ListSection>

      <ListSection>
        <ListRow title="Edit in Account" subtitle="Settings → Account" to="/settings/account" />
      </ListSection>
    </>
  );
}
