Feature: Archived segments
  The turns that a compaction takes out of a thread are kept as a segment, and so
  is what was said in a thread that is archived. Each thread numbers its segments
  from 0. The user can read them all, and the character can search them unless
  they are excluded.

  Background:
    Given the character "ada"
    And ada has a thread "Garden" with segments 0 and 1

  Rule: What is archived can still be read

    Scenario: The segments of a thread are listed
      When the user runs "shore segments"
      Then each segment is listed with when its messages were written and how many turns it holds
      And with its label and its note, where it has them
      And an excluded segment is marked as excluded from search

    Scenario: A segment is read
      When the user runs "shore log --segment 0"
      Then the command prints the messages of segment 0

    Scenario: A message is looked up by its ID
      Given ada has a thread "Roof", forked from "Garden" before segment 1 was archived
      And a message of segment 1 was copied to "Roof"
      When the user runs "shore segments find" with the message's ID
      Then the command names segment 1 of "Garden" and the current context of "Roof"

  Rule: Shore gives each new segment a label that says what it holds

    Scenario: The label is written along with the handover
      When the user compacts "Garden"
      Then ada writes a label for the new segment together with the handover

    Scenario Outline: A segment made without a handover is labelled after it is archived
      When the user <does this>
      Then the segment is archived first
      And the thread's chat model is then asked for a label for it

      Examples:
        | does this                            |
        | compacts "Garden" without a handover |
        | archives "Garden"                    |

    Scenario: A thread is archived with its project
      Given "Garden" is in the project "House"
      When the user archives "House"
      Then the segment that holds what was said in the thread is labelled "Garden"

    Scenario Outline: A new segment is left without a label
      Given <case>
      When the user compacts "Garden" without a handover
      Then the new segment is archived all the same
      And it has no label

      Examples:
        | case                                                  |
        | compaction.label_segments is false                    |
        | neither ada nor the user said anything in those turns |
        | the model refuses to write a label                    |

    Scenario: A label is short
      When the model writes a label of 200 characters
      Then the label is cut at a word to at most 160 characters

    Scenario: The user is faster than the model
      Given the model is being asked for a label for segment 1
      When the user labels the segment "First frost"
      Then the segment keeps the label "First frost"

  Rule: The user can change a segment's label and note

    Scenario: A segment gets a label and a note
      When the user runs "shore segments set 0 --label 'Sowing' --note 'Keep for spring'"
      Then segment 0 is listed as "Sowing" with the note "Keep for spring"

    Scenario: The model is asked to label an older segment
      Given segment 0 has no label
      When the user runs "shore segments set 0 --auto-label"
      Then segment 0 gets a label from the thread's chat model

    Scenario: A segment that has a label is passed over
      Given segment 0 has the label "Sowing"
      When the user runs "shore segments set 0 --auto-label"
      Then segment 0 keeps the label "Sowing"
      And the command says that --replace would write another

  Rule: The character does not find what is in an excluded segment

    Scenario: The user excludes a segment
      When the user runs "shore segments set 0 --exclude"
      Then ada no longer finds the messages of segment 0 when it searches its chat logs
      And the user can still read them

    Scenario: The user includes the segment again
      Given segment 0 is excluded
      When the user runs "shore segments set 0 --no-exclude"
      Then ada finds the messages of segment 0 again
