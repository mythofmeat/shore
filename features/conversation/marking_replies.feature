Feature: Marking replies
  The user can like or dislike a reply, or words in it, and say why. A mark is
  about one response of the reply. Marks let the user compare models, and say
  what to do differently when a reply is written again.

  Background:
    Given the character "ada"
    And ada has a thread "Garden"
    And ada's last reply there is "Water the *south* bed at dawn"

  Rule: A response has at most one mark, and so does each phrase in it

    Scenario: The user dislikes a reply and says why
      When the user runs "shore msg dislike --reason 'Too curt'"
      Then the reply is marked as disliked, with that reason

    Scenario: The user changes their mind
      Given the user has disliked the reply
      When the user likes the reply
      Then its only mark is a like

    Scenario: The user marks some of the words
      When the user runs "shore msg like --phrase 'The South bed'"
      Then "the *south* bed" is marked as liked, though its capitals and formatting differ
      And the reply as a whole has no mark

    Scenario: The words aren't in the reply
      When the user runs "shore msg like --phrase 'the north bed'"
      Then Shore refuses because the reply doesn't have those words

    Scenario: The user takes a mark back
      Given the user has liked the reply
      When the user runs "shore msg unmark"
      Then the reply has no mark

  Rule: Unless told otherwise, a mark goes on the active response of the last reply

    Scenario: The user has written again since
      Given the user has sent another message, and it has no reply yet
      When the user runs "shore msg like"
      Then ada's last reply is marked as liked

    Scenario: The user marks another response
      Given ada's last reply has 2 responses, and the second is active
      When the user runs "shore msg dislike --response 1"
      Then the first response is marked as disliked
      And the second has no mark

    Scenario: The user marks a reply that has been archived
      Given a reply in an archived segment of "Garden" has the ID "m_3f9a2c"
      When the user runs "shore msg like m_3f9a2c"
      Then that reply is marked as liked

  Rule: A mark takes its tags from the config

    Scenario Outline: The user gives a tag
      Given the config has:
        """
        [marks]
        like_tags = ["warm"]
        dislike_tags = ["cold"]
        """
      When the user runs "shore msg like --tag <tag>"
      Then <outcome>

      Examples:
        | tag  | outcome                                                 |
        | warm | the reply is marked as liked, with the tag "warm"       |
        | cold | Shore refuses because "cold" isn't one of the like tags |

    Scenario: The config has no tags
      Given the config says nothing about marks
      When the user runs "shore msg marks"
      Then the tags for a dislike are "didn't look hard enough", "out of character", "too long" and "repetitive"
      And there are no tags for a like

  Rule: A mark lasts as long as its reply

    Scenario: The marked reply is archived
      Given the user has liked the reply
      When the reply is moved into a segment by a compaction
      Then it is still marked as liked

    Scenario: The marked reply is in a fork
      Given the user has liked the reply and then forked "Garden" as "Roof"
      When the user takes back the mark on the reply in "Roof"
      Then the reply in "Garden" is still marked as liked

    Scenario: The marked reply is deleted
      Given the user has liked the reply
      When the user deletes the reply
      Then the mark is gone

  Rule: The model isn't told of a mark until the user asks for another take or says what was wrong

    Scenario: The user goes on after marking a reply
      Given the user has disliked the reply as "Too curt"
      When the user sends their next message
      Then the model is sent the reply without the mark

    Scenario: The user asks for another take of a marked reply
      Given the user has liked "the *south* bed" in the reply
      When the user runs "shore msg regen --another-take"
      Then the model is sent the reply with the words that the user liked

  Rule: The user can compare how models are doing

    Scenario: The user looks at all marks
      When the user runs "shore marks"
      Then each model and reasoning effort has a row
      And the row says how many responses it wrote, and how many were regenerated, liked and disliked
      And below them is how often each tag was given

    Scenario Outline: The user narrows the report down
      When the user runs "<command>"
      Then <what is shown>

      Examples:
        | command               | what is shown                                      |
        | shore marks --by week | each week has a row instead, from Monday to Sunday |
        | shore marks --last 7d | only responses from the last 7 days are counted    |
        | shore -c ada marks    | only ada's responses are counted                   |

    Scenario: A mark on some of the words
      Given the user has liked only "the *south* bed" in the reply, with the tag "warm"
      When the user runs "shore marks"
      Then "warm" is counted among the tags
      But the reply isn't counted as liked
