import { useId } from "react";
import { Platform } from "react-native";
import Svg, { ClipPath, Defs, FeColorMatrix, FeComposite, Filter, G, Image, Path, Rect, Use } from "react-native-svg";

import type { ResolvedCharacterSprite } from "../avatar/assetRegistry";
import { sourceFrameTransform, spriteImageRect, spriteTransform, trouserTuckPath, trouserTuckSlices } from "../avatar/spriteLayout";
import { avatarTintMatrix, hairShadingMatrices, skinDetailMatrix, SKIN_DETAIL_NEUTRAL_MASKS } from "../avatar/colorize";

const FILTER_COLOR_SPACE = Platform.OS === "android" ? "sRGB" : "linearRGB";

/** One shared coordinate space keeps clipping identical at every avatar size. */
export default function CharacterSpriteLayers({ sprites, tintColors, grounded = false }: {
  sprites: readonly ResolvedCharacterSprite[];
  tintColors: Readonly<Record<"skin" | "hair" | "eyes", string>>;
  grounded?: boolean;
}) {
  const id = useId().replace(/:/g, "");
  // Array positions change when a style adds/removes rear hair. Native <Use>
  // references must never retarget a face image to a different sprite/frame.
  const spriteIds = sprites.map(({ key }) => `${id}-sprite-${Array.from(key, char => char.codePointAt(0)!.toString(16)).join("-")}`);
  const tuckId = `${id}-tuck`;
  const hairClip = sprites.find(sprite => sprite.hairClip)?.hairClip;
  const headClip = sprites.find(sprite => sprite.headClip)?.headClip;
  const tuckPonytail = sprites.some(sprite => sprite.tuckPonytail);
  const fullOutfit = sprites.some(sprite => sprite.fullOutfit);
  const hasNeutralDetails = sprites.some(sprite => sprite.neutralDetails);
  const detailMatrix = skinDetailMatrix(tintColors.skin, FILTER_COLOR_SPACE);
  const hairShading = hairShadingMatrices(sprites.find(sprite => sprite.tint === "hair")?.key.split(":")[0], FILTER_COLOR_SPACE);
  const cuffs = sprites.flatMap(sprite => sprite.bootCuff ? [sprite.bootCuff] : []);
  const tuckPath = trouserTuckPath(cuffs);
  const coveredLegs = !fullOutfit && cuffs.length > 0 && sprites.some(sprite => sprite.layer === "bottoms");
  const plans = sprites.map(sprite => !fullOutfit && sprite.trouserLegs && trouserTuckSlices(cuffs, sprite.trouserLegs));

  return (
    // Replace the complete native definition/reference graph atomically when
    // composition, geometry or tint changes. Pending old images stay on old nodes.
    <Svg testID="character-sprite-layers" key={JSON.stringify([sprites, tintColors])} width="100%" height="100%"
      viewBox={grounded ? "0 -64 1254 1272" : "0 -64 1254 1318"}
      preserveAspectRatio={grounded ? "xMidYMax meet" : "xMidYMid meet"}>
      <Defs>
        {Object.entries(tintColors).map(([channel, color]) => (
          <Filter key={channel} id={`${id}-tint-${channel}`} x="-10%" y="-10%" width="120%" height="120%">
            {channel === "hair" && <>
              <FeColorMatrix in="SourceGraphic" type="matrix" values={hairShading.shadow} result="hair-shadow" />
              <FeColorMatrix in="SourceGraphic" type="matrix" values={hairShading.highlight} result="hair-highlight" />
              <FeComposite in="hair-shadow" in2="hair-highlight" operator="arithmetic" k1={0} k2={0.72} k3={0.28} k4={0} result="hair-shading" />
            </>}
            <FeColorMatrix
              in={channel === "hair" ? "hair-shading" : undefined}
              type="matrix"
              values={avatarTintMatrix(channel as "skin" | "hair" | "eyes", color, FILTER_COLOR_SPACE)}
            />
          </Filter>
        ))}
        {hasNeutralDetails && (
          <Filter id={`${id}-neutral-details`} x="-10%" y="-10%" width="120%" height="120%">
            <FeColorMatrix in="SourceGraphic" type="saturate" values={[0]} result="neutral" />
            {detailMatrix && <>
              {SKIN_DETAIL_NEUTRAL_MASKS.map((values, index) => (
                <FeColorMatrix key={index} in="SourceGraphic" type="matrix" values={values} result={`neutral-mask-${index}`} />
              ))}
              <FeComposite in="neutral-mask-0" in2="neutral-mask-1" operator="in" result="skin-details" />
              <FeColorMatrix in="skin-details" type="matrix" values={detailMatrix} result="adapted" />
              {/* atop restores the exact original alpha, including antialiased contours. */}
              <FeComposite in="adapted" in2="neutral" operator="atop" />
            </>}
          </Filter>
        )}
        {hairClip && <ClipPath id={`${id}-hair`}><Path d={hairClip} /></ClipPath>}
        {headClip && <ClipPath id={`${id}-head`}><Path d={headClip} /></ClipPath>}
        {tuckPath && <ClipPath id={tuckId}><Path d={tuckPath} /></ClipPath>}
        <ClipPath id={`${id}-right-leg`}><Rect x={0} y={0} width={627} height={1254} /></ClipPath>
        <ClipPath id={`${id}-left-leg`}><Rect x={627} y={0} width={627} height={1254} /></ClipPath>
        {/* Keep skin inside the neckline, without the starter shirt or hip edges. */}
        <ClipPath id={`${id}-dress-underlay`}><Rect x={584} y={0} width={86} height={390} /></ClipPath>
        <ClipPath id={`${id}-dress-legs`}><Rect x={0} y={900} width={1254} height={354} /></ClipPath>
        {sprites.map(({ key, frame, source, clipPath, tint, neutralDetails }, index) => (
          <G key={key}>
            {frame && <ClipPath id={`${spriteIds[index]}-frame`}><Rect {...frame.destination} /></ClipPath>}
            {frame?.sourceClipPath && <ClipPath id={`${spriteIds[index]}-source`}>
              <Path d={frame.sourceClipPath} transform={sourceFrameTransform(frame)} clipRule="evenodd" fillRule="evenodd" />
            </ClipPath>}
            {clipPath && <ClipPath id={`${spriteIds[index]}-shape`}><Path d={clipPath} clipRule="evenodd" fillRule="evenodd" /></ClipPath>}
            <G
              id={`${spriteIds[index]}-image`}
              clipPath={frame ? `url(#${spriteIds[index]}-frame)` : undefined}
              filter={tint ? `url(#${id}-tint-${tint})`
                : neutralDetails ? `url(#${id}-neutral-details)` : undefined}
            >
              <G clipPath={clipPath ? `url(#${spriteIds[index]}-shape)` : undefined}>
                <G clipPath={frame?.sourceClipPath ? `url(#${spriteIds[index]}-source)` : undefined}>
                  <Image href={source} {...spriteImageRect(frame)} preserveAspectRatio="none" />
                </G>
              </G>
            </G>
          </G>
        ))}
        {plans.map((plan, index) => plan && (
          <G key={sprites[index].key}>
            <ClipPath id={`${spriteIds[index]}-top`}><Rect x={0} y={0} width={1254} height={plan.startY + 0.25} /></ClipPath>
            {plan.slices.map((slice, band) => (
              <ClipPath key={band} id={`${spriteIds[index]}-band-${band}`}><Rect {...slice.clip} /></ClipPath>
            ))}
          </G>
        ))}
      </Defs>
      {sprites.map(({ key, frame, layer, region, hairPart }, index) => {
        const isLeg = region && /Leg|foot/.test(region);
        // Pants plus boots cover the entire leg. Omitting that body layer also
        // prevents skin wedges where the fabric has a narrower silhouette.
        if (isLeg && coveredLegs) return null;
        if (fullOutfit && layer === "bottoms") return null;
        const tuck = tuckPath && (layer === "bottoms" || isLeg);
        const plan = plans[index];
        const href = `#${spriteIds[index]}-image`;
        const lowerPonytail = tuckPonytail && hairPart === "ponytail";
        const clipId = tuck ? tuckId
          : headClip && region === "head" ? `${id}-head`
          : hairClip && !lowerPonytail && (layer === "hairFront" || layer === "hairBack" || layer === "hairDrape") ? `${id}-hair`
          : undefined;
        const bodyClip = fullOutfit && (region === "torso" || region === "neck") ? `${id}-dress-underlay`
          : fullOutfit && isLeg ? `${id}-dress-legs`
            : undefined;
        return (
          <G key={key} clipPath={bodyClip ? `url(#${bodyClip})` : undefined}>
          <G clipPath={clipId ? `url(#${clipId})` : undefined}>
            {plan ? <>
              <Use href={href} clipPath={`url(#${spriteIds[index]}-top)`} />
              {plan.slices.map((slice, band) => (
                <G key={band} clipPath={`url(#${spriteIds[index]}-band-${band})`}>
                  <G transform={`matrix(${slice.scaleX} 0 0 1 ${slice.translateX} 0)`}>
                    <Use href={href} clipPath={`url(#${id}-${slice.sourceHalf.x === 0 ? "right" : "left"}-leg)`} />
                  </G>
                </G>
              ))}
            </> : <Use href={href} transform={lowerPonytail ? "translate(-12 55)" : spriteTransform(frame)} />}
          </G>
          </G>
        );
      })}
    </Svg>
  );
}
