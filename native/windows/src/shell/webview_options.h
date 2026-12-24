// What a WebView2 browser is started with: its flags and one scheme of ours (Microsoft's own option classes need WRL).
#pragma once
#include "com.h"

#include <WebView2.h>

#include <string>
#include <vector>

namespace rigwin {

/** A page that isn't seen keeps its clocks. */
inline constexpr wchar_t kAwake[] = L"--disable-background-timer-throttling --disable-renderer-backgrounding "
                                    L"--disable-backgrounding-occluded-windows "
                                    L"--disable-features=CalculateNativeWinOcclusion,msSmartScreenProtection";

/** `scheme`: its addresses have a host and count as secure; only the pages of `origins` may ask it for anything. */
Com<ICoreWebView2EnvironmentOptions> environmentOptions(std::wstring args, std::wstring scheme, std::vector<std::wstring> origins);

}  // namespace rigwin
