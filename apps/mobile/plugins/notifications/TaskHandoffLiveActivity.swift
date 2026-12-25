import ActivityKit
import SwiftUI
import WidgetKit
internal import ExpoWidgets

private struct LiveActivityAttributes: ActivityAttributes {
  var url: String?
  struct ContentState: Codable, Hashable {
    var name: String
    var props: String
  }
}

private struct ActivitySections {
  let id: String
  let nodes: [String: Any]

  init(_ context: ActivityViewContext<LiveActivityAttributes>) {
    id = context.activityID
    let state = context.state
    var props = (try? JSONSerialization.jsonObject(with: Data(state.props.utf8)) as? [String: Any]) ?? [:]
    if props["generation"] != nil {
      props["detail"] = ""
      props["message"] = ""
    }
    if props["generation"] != nil || props["preview"] != nil, let preview = ActivityPreview.resolve(props, source: .widget) {
      if !preview.title.isEmpty { props["title"] = preview.title }
      if !preview.message.isEmpty { props["message"] = preview.message }
    }
    props.removeValue(forKey: "preview")
    props.removeValue(forKey: "previewProof")
    let layout = WidgetsStorage.getString(forKey: "__expo_widgets_live_activity_\(state.name)_layout") ?? ""
    var environment: [String: Any] = [:]
    if #available(iOSApplicationExtension 16.2, *), context.isStale {
      environment["isStale"] = true
      props["statusLabel"] = Locale.current.language.languageCode?.identifier == "zh" ? "上次状态" : "Last known status"
    }
    nodes = evaluateLayout(layout: layout, props: props, environment: environment)
  }

  @ViewBuilder func view(_ name: String) -> some View {
    if let node = nodes[name] as? [String: Any] {
      WidgetsDynamicView(name: id, kind: .liveActivity, node: node)
        .privacySensitive(name == "banner" || name == "bannerSmall" || name == "expandedBottom")
    }
  }
}

@available(iOSApplicationExtension 18.0, *)
private struct ActivityBanner: View {
  @Environment(\.activityFamily) var family
  let sections: ActivitySections
  var body: some View { sections.view(family == .small ? "bannerSmall" : "banner") }
}

private struct TaskHandoffLiveActivity: Widget {
  var body: some WidgetConfiguration {
    let configuration = ActivityConfiguration(for: LiveActivityAttributes.self) { context in
      let sections = ActivitySections(context)
      Group {
        if #available(iOSApplicationExtension 18.0, *) {
          ActivityBanner(sections: sections)
        } else {
          sections.view("banner")
        }
      }.widgetURL(context.attributes.url.flatMap(URL.init(string:)))
    } dynamicIsland: { context in
      let sections = ActivitySections(context)
      return DynamicIsland {
        DynamicIslandExpandedRegion(.leading) { sections.view("expandedLeading") }
        DynamicIslandExpandedRegion(.trailing) { sections.view("expandedTrailing") }
        DynamicIslandExpandedRegion(.bottom) { sections.view("expandedBottom") }
      } compactLeading: {
        sections.view("compactLeading")
      } compactTrailing: {
        sections.view("compactTrailing")
      } minimal: {
        sections.view("minimal")
      }.widgetURL(context.attributes.url.flatMap(URL.init(string:)))
    }
    if #available(iOSApplicationExtension 18.0, *) {
      return configuration.supplementalActivityFamilies([.small, .medium])
    } else {
      return configuration
    }
  }
}
