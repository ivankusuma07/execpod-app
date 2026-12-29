import Image from "next/image";
import Link from "next/link";

export function Logo() {
  return (
    <Link href="/" className="flex items-center gap-2.5" aria-label="ExecPod home">
      <Image src="/logo-mark.svg" alt="" width={30} height={30} priority unoptimized />
      <span className="text-lg font-semibold tracking-[-0.01em] max-[359px]:hidden">ExecPod</span>
    </Link>
  );
}
