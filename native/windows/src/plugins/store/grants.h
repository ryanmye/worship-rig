// What a plugin asks for beyond what the user allowed, and its settings form (RigPluginGrants.swift).
#pragma once
#include <string>
#include <vector>

#include "store.h"

namespace rigplug {

namespace grants {
/** What `requested` asks for that `approved` doesn't grant, in the manifest's own shape; all of it when `approved` is
 *  absent. A read entry counts by its place in the list: an importer's picks are bound to it. */
J added(const J &approved, const J &requested);
/** The user allowed everything `requested` asks for (never before a first yes). */
bool covers(const J &approved, const J &requested);
/** The same for an update: a signed plugin's from the catalogue (`trusted`) may bring other exports, which do nothing
 *  until the user teaches one to a pedal or key. */
bool coversUpdate(const J &approved, J requested, bool trusted);
bool same(const J &a, const J &b);
struct ExportChange {
  int added = 0;
  J gone = J::arr();  // [{"name","label"}]
};
ExportChange exportChange(const J &from, const J &to);
}  // namespace grants

namespace form {
/** {"fields","values","secrets":{key: isSet},"version"}: never a secret's value. */
J view(const J &stored, const Manifest &m);
/** The labels of required fields without a value. */
std::vector<std::string> missing(const J &values, const Manifest &m);
}  // namespace form

}  // namespace rigplug
